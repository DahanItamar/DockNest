import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { db, id, audit, transaction } from '../db.js';
import { deploymentHeld } from '../deployment-hold.js';
import { storageCapacity } from '../storage.js';
import { transport, siteInfo, enqueueBackup, uploadBackupTo, jobRunners, captureHooks, discardIncrementalState, editingSite, lockedSite, needsRecovery, excludedFrom } from '../engine.js';
import { maintenancePage } from '../maintenance/page.js';
import { incrementalSettings, chainSize } from '../incremental.js';
import { installActive } from '../installs.js';
import { launchActive, launchHeld } from '../launches/hold.js';
import { cleanupHeld } from '../cleanup-hold.js';
import { evaluateMove, preflightHash, describeDuration } from './preflight.js';
import { cleanEngines } from '../runtime.js';
import { folderPlaces, requiredParts } from '../mount-choices.js';
import { coverageConflict } from '../site-coverage.js';
import { initialSteps, planSteps, stepDefinition, nextAction, beginStep, completeStep, failStep, skipStep, undoneStep, undoFailedStep, applyTransition, answerGate, cancelDecision, recoverStep, isTerminal, switchStarted, wentLive, rollbackPlan, MoveStateError } from './state.js';
import { confirmKnownGood } from '../keys-safe/scan.js';
import { checkDns, currentRecords, cloudflare, ipv4, cloudflareProxied } from './dns.js';
import { moveDomains, checkDomains } from '../domains/check.js';
import { jobClaimable, jobNeedsRecovery } from '../job-claim.js';
import { MOVE_HOLDS_OLD } from './hold.js';
import { blocksChanges, heldByPerson, maintenanceActive, requestCheck, forgetState } from '../maintenance/state.js';

export const RETENTION_DAYS = 7;
export const DRAFT_TTL_MS = 60 * 60 * 1000;
export const QUEUE_LIMITS = Object.freeze({ online: 6 * 3600, stopped: 1800 });
const STOP_COPY = Object.freeze({ attempts: 3, waitMs: 10000, limitMs: 300000 });
const now = () => new Date().toISOString();
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const tableReady = () => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='site_moves'").get();

export function loadMove(moveId) {
  const row = db.prepare('SELECT * FROM site_moves WHERE id=?').get(moveId);
  return row ? { ...row, options: JSON.parse(row.options), preflight: JSON.parse(row.preflight), cancel_requested: !!row.cancel_requested } : null;
}
export const SWITCH_BACK_STEPS = Object.freeze(['sb_stop_new', 'sb_start_old', 'sb_dns', 'sb_finalize']);
export const REMOVE_STEP = 'remove_old';
export const RETIRE_STEP = 'retire_old';
export const KEEP_STEP = 'sb_keep_new';
export const moveLimits = { scale: 1 };
export function loadSteps(move) {
  const order = [...planSteps(move.options).map(step => step.name), ...SWITCH_BACK_STEPS, KEEP_STEP, REMOVE_STEP, RETIRE_STEP];
  return db.prepare('SELECT * FROM site_move_steps WHERE move_id=?').all(move.id)
    .map(row => ({ ...row, resources: JSON.parse(row.resources), result: JSON.parse(row.result) }))
    .sort((a, b) => order.indexOf(a.step) - order.indexOf(b.step));
}
function saveMove(move) {
  db.prepare('UPDATE site_moves SET state=?,waiting_for=?,cancel_requested=?,error=?,updated_at=?,switched_at=?,retain_until=?,finished_at=?,backup_id=?,final_backup_id=?,preflight=?,preflight_hash=? WHERE id=?')
    .run(move.state, move.waiting_for ?? null, move.cancel_requested ? 1 : 0, move.error ? String(move.error).slice(0, 2000) : null, move.updated_at ?? now(), move.switched_at ?? null, move.retain_until ?? null, move.finished_at ?? null, move.backup_id ?? null, move.final_backup_id ?? null, JSON.stringify(move.preflight), move.preflight_hash, move.id);
}
function saveStep(step) {
  db.prepare('UPDATE site_move_steps SET attempt=?,state=?,started_at=?,finished_at=?,resources=?,result=? WHERE move_id=? AND step=?')
    .run(step.attempt, step.state, step.started_at, step.finished_at, JSON.stringify(step.resources ?? {}), JSON.stringify(step.result ?? {}), step.move_id, step.step);
}
function transition(move, to, changes = {}) {
  const next = applyTransition(move, to, now(), changes);
  saveMove(next);
  if (['rolled_back', 'cancelled', 'failed', 'recovery_required'].includes(to)) { audit('worker', 'move.' + to, move.id, { site: move.site_id }); requestCheck(move.site_id); }
  return next;
}

export const moveTransport = { remote: (server, request, options) => transport.remote(server, request, () => {}, () => {}, options), upload: uploadBackupTo, wait: ms => new Promise(resolve => setTimeout(resolve, ms)) };
const LOCKED = new Set(['deploy-restore', 'deploy-teardown', 'move-test', 'move-resume-source', 'move-retire-source', 'move-finalize-target', 'move-certificate', 'move-stop-target', 'move-start-target', 'move-unretire-source', 'move-remove-old']);
async function remote(server, request, signal) {
  const locked = LOCKED.has(request.operation);
  const options = { ...(locked ? { keepStdinOpen: true } : {}), signal };
  for (let attempt = 1; ; attempt++) {
    try { return await moveTransport.remote(server, locked ? { ...request, watchStdin: true } : request, options); }
    catch (error) { if (error.remoteReported || error.aborted || signal?.aborted || attempt >= 3) throw Object.assign(error, { serverId: server.id }); await moveTransport.wait(2000 * attempt); }
  }
}
const onCopy = (move, operation, extra) => { const { compose } = move.preflight.plan; return { operation, moveId: move.id, ...(compose ? { compose: { project: compose.project, workingDir: compose.workingDir, files: compose.files } } : {}), ...extra }; };
async function serverStatus(move, serverId, signal) {
  try { return (await moveTransport.remote(server(serverId), { operation: 'move-lock-status', moveId: move.id }, { signal })).busy ? 'busy' : 'idle'; }
  catch (error) { return error.hostKeyRejected ? 'rejected' : notConnected(error) ? 'gone' : 'refused'; }
}
const isLost = status => ['gone', 'rejected'].includes(status);
const noteOldServer = (moveId, lost) => transaction(() => {
  const move = loadMove(moveId);
  if (!!move.preflight.oldLost !== lost) saveMove({ ...move, preflight: { ...move.preflight, oldLost: lost } });
});
async function oldServerStatus(move, signal) {
  const status = await serverStatus(move, move.source_server_id, signal);
  noteOldServer(move.id, isLost(status));
  return status;
}
async function refuseWhileOldServerAnswers(move, next) {
  const status = await oldServerStatus(move), { name } = server(move.source_server_id);
  if (!isLost(status)) throw httpError(409, status === 'refused' ? `${name} answers, but DockNest cannot use it. Open Servers and test the connection; then ${next}.` : `${name} answers again, so ${next}.`);
}
async function serversIdle(move, serverIds = [move.source_server_id, move.target_server_id], signal) {
  for (const serverId of serverIds) if (await serverStatus(move, serverId, signal) !== 'idle') return false;
  return true;
}
const CONNECTION_ERRORS = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);
const notConnected = error => !error.remoteReported && !error.hostKeyVerified && (CONNECTION_ERRORS.has(error.code) || error.level === 'client-timeout');
const lostServer = error => notConnected(error) || !!error.hostKeyRejected;
const helperDidNotRun = error => !error.remoteReported && !error.aborted && error.exitCode == null && !error.status;
const foundOldLost = (move, error) => (lostServer(error) && error.serverId === move.source_server_id ? { ...move, preflight: { ...move.preflight, oldLost: true } } : move);
const plain = error => String(error?.remoteReported || error?.status ? error.message : `The server connection failed (${error?.code || error?.name || 'error'}). DockNest tried 3 times.`).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/gi, '').slice(0, 500);
const server = serverId => db.prepare('SELECT * FROM servers WHERE id=?').get(serverId);
const stepOf = (steps, name) => steps.find(step => step.step === name);
function copyMayRun(move, steps) {
  const live = stepOf(steps, 'deploy_final');
  return move.preflight.plan.kind !== 'static' && live.attempt > 0 && live.state !== 'undone' && live.resources.started !== false && !live.resources.stopped;
}
const appStopped = (move, steps) => rollbackPlan(move, steps).some(item => item.undo === 'resume-source');
const undoNeedsName = (move, steps) => move.state === 'recovery_required' && !wentLive(move, steps) && appStopped(move, steps) && copyMayRun(move, steps);
const isFinished = move => ['completed', 'retention_expired'].includes(move.state);
const removing = steps => ['pending', 'running'].includes(stepOf(steps, REMOVE_STEP)?.state);
const copyRemoved = steps => stepOf(steps, 'deploy_final')?.state === 'undone';
const backStarted = steps => !!stepOf(steps, 'sb_start_old') && !copyRemoved(steps);
const nameUsedUp = steps => { const keep = stepOf(steps, KEEP_STEP); return keep?.attempt > 0 && !keep.resources.startAnyway && stepOf(steps, 'sb_start_old').attempt > 0; };
const copyRuns = steps => !backStarted(steps) && stepOf(steps, 'deploy_final')?.state === 'done';
const oldStarted = steps => stepOf(steps, 'sb_start_old')?.state === 'done';
const canSwitchBack = (move, steps) => (isFinished(move) && !removing(steps)) || (move.state === 'waiting' && move.waiting_for === 'dns')
  || (move.state === 'recovery_required' && wentLive(move, steps) && !oldStarted(steps) && (stepOf(steps, 'sb_stop_new')?.state !== 'done' || !!stepOf(steps, KEEP_STEP)));
function withoutOldServer(move, steps) {
  if (!move.preflight.oldLost) return null;
  if (move.state === 'rolling_back') return !wentLive(move, steps) && appStopped(move, steps) ? 'leave-stopped' : null;
  if (move.state !== 'recovery_required') return null;
  if (oldStarted(steps)) return null;
  if (move.preflight.copyMissing) return 'leave-stopped';
  if (backStarted(steps)) return 'keep-new';
  if (!wentLive(move, steps)) return appStopped(move, steps) ? 'leave-stopped' : null;
  return ['failed', 'running'].includes(stepOf(steps, 'finalize').state) ? 'finish' : null;
}
const canForgetOldCopy = (move, steps) => isFinished(move) && !!move.preflight.oldLost && !removing(steps) && !['pending', 'running'].includes(stepOf(steps, RETIRE_STEP)?.state);

const literal = host => (isIP(host) ? [host] : []);
async function resolved(host) { if (isIP(host)) return [host]; try { return (await lookup(host, { all: true })).map(entry => entry.address); } catch { return []; } }
function lastBackup(siteId) {
  const backup = db.prepare('SELECT b.id,b.size,b.captured_at,j.started_at,j.finished_at FROM backups b JOIN jobs j ON j.id=b.job_id WHERE b.site_id=? AND b.verified=1 ORDER BY b.captured_at DESC LIMIT 1').get(siteId);
  if (!backup) return null;
  const seconds = backup.started_at && backup.finished_at ? Math.max(1, (Date.parse(backup.finished_at) - Date.parse(backup.started_at)) / 1000) : undefined;
  return { ...backup, seconds };
}
function healthPath(cfg) { try { const url = new URL(cfg.healthUrl); return (url.pathname || '/') + url.search; } catch { return '/'; } }

const targetEngines = target => { try { return cleanEngines(JSON.parse(target.capabilities || '{}')?.engines); } catch { return []; } };
export async function previewFacts(siteId, targetServerId, options, ownMove = null) {
  const { site, server: source } = siteInfo(siteId);
  const target = server(targetServerId);
  if (!target) throw httpError(404, 'Target server not found.');
  const cfg = site.config;
  let sourceFacts;
  try { sourceFacts = await remote(source, { operation: 'move-facts', role: 'source', config: cfg, hosts: [source.host] }); }
  catch (error) { throw httpError(409, error.remoteReported ? `DockNest could not read ${site.name} on ${source.name}: ${error.message}` : `${source.name} could not be reached. Open Servers and test the connection.`); }
  const sf = sourceFacts.site;
  let targetFacts = null, hostKeyOk = true;
  if (target.id !== source.id) {
    try { targetFacts = await remote(target, { operation: 'move-facts', role: 'target', config: { stagingRoot: cfg.stagingRoot || '/var/lib/docknest' }, probe: { ...(sf.kind !== 'static' && sf.domains.length ? { maintenance: targetMaintenanceDirectory(site) } : {}), paths: sf.bindPaths, names: { ...sf.names, composeProject: sf.compose?.project ?? null }, apparmor: sf.hardening?.apparmor ?? [], seccomp: sf.hardening?.seccomp ?? [], sockets: (sf.runtimeSockets ?? []).map(item => item.source) } }); }
    catch (error) { hostKeyOk = !error.hostKeyRejected; }
  }
  const backup = lastBackup(site.id);
  const others = db.prepare("SELECT preflight FROM site_moves WHERE target_server_id=? AND site_id<>? AND state NOT IN ('draft','rolled_back','cancelled','failed','switched_back','cleaned')").all(target.id, site.id);
  const reservedPorts = others.flatMap(row => { try { return JSON.parse(row.preflight).plan.portMap.map(entry => entry.to); } catch { return []; } });
  const capacity = await storageCapacity().catch(() => null);
  const domain = sf.domains[0];
  const records = !domain ? [] : options.dnsMode === 'cloudflare' ? (await cloudflare.records(domain)) ?? [] : await currentRecords(domain);
  if (domain && options.dnsMode === 'cloudflare' && !cloudflare.zoneFor(domain)) throw httpError(400, `The saved Cloudflare token does not cover ${domain}. Choose "I'll change DNS myself" or connect a token for that zone.`);
  const targetAddresses = [...new Set([...(await resolved(target.host)), ...(targetFacts?.addresses ?? [])])];
  const recordValue = [...literal(target.host), ...targetAddresses].find(ipv4) ?? null;
  const recordValue6 = (targetFacts?.addresses ?? []).find(value => isIP(value) === 6 && !/^f[cde]|^::1$/i.test(value)) ?? null;
  const sourceValue = [...literal(source.host), ...(await resolved(source.host)), ...(sourceFacts.addresses ?? [])].find(ipv4) ?? null;
  const domainPaths = await movePaths(site, source, sf.domains, options);
  const composeOverride = sf.kind === 'compose' && !!sf.compose && composeAtLeast(targetFacts?.composeVersion, [2, 24]);
  const mailBlocking = sf.kind !== 'static' && !!targetFacts?.firewall?.mailBlocking;
  const facts = {
    site: { ...(cfg.runtime ? { runtime: cfg.runtime } : {}), id: site.id, name: site.name, kind: sf.kind, domains: sf.domains, containerCount: sf.containerCount, architecture: sf.architecture, packageBytes: backup ? chainSize(backup.id) : 0,
      ports: sf.ports, bindPaths: sf.bindPaths, handPlaced: sf.handPlaced, runtimeSockets: sf.runtimeSockets ?? [], ...(sf.leftOut ? { leftOut: sf.leftOut } : {}), ...(requiredParts(cfg.mountExclusions).length ? { requiredOutside: requiredParts(cfg.mountExclusions) } : {}), names: sf.names, networks: sf.networks, nginxDirectives: sf.nginxDirectives, maintenanceReady: sf.maintenanceReady ?? undefined, env: sf.env, hardening: sf.hardening, domainPaths,
      ...(composeOverride ? {} : { unsupported: sf.unsupported, unreadableMounts: sf.unreadableMounts, cpuLimits: sf.cpuLimits }), timings: backup?.seconds ? { backupSeconds: backup.seconds } : undefined },
    source: { id: source.id, name: source.name, addresses: [...new Set([...(await resolved(source.host)), ...(sourceFacts.addresses ?? [])])], ownership: sourceFacts.ownership },
    target: targetFacts ? { maintenanceFlag: targetFacts.probe?.maintenanceFlag, engines: targetEngines(target), id: target.id, name: target.name, reachable: true, hostKeyOk, ...targetFacts, existingPaths: targetFacts.probe?.existingPaths ?? [], folderUsers: targetFacts.probe?.folderUsers, unreadableContainers: targetFacts.probe?.unreadableContainers, socketProblems: targetFacts.probe?.socketProblems, conflicts: targetFacts.probe?.conflicts ?? {}, apparmorLoaded: targetFacts.probe?.apparmorLoaded, apparmorEnabled: targetFacts.probe?.apparmorEnabled, seccompPresent: targetFacts.probe?.seccompPresent, reservedPorts }
      : { id: target.id, name: target.name, reachable: target.id === source.id, hostKeyOk, freeBytes: 0 },
    state: { sameServer: target.id === source.id, recovery: lockedSite(site.id) ? needsRecovery(site.name) : null, busy: !!db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND type<>'site-move' AND status IN ('queued','running','recovery_required')").get(site.id) || !!editingSite(site.id) || maintenanceActive(site.id), maintenanceOn: heldByPerson(site.id),
      archived: !!db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(site.id), deploymentHold: deploymentHeld(db),
      activeMove: !!db.prepare("SELECT 1 FROM site_moves WHERE site_id=? AND id<>? AND state NOT IN ('draft','rolled_back','cancelled','failed','switched_back','cleaned')").get(site.id, ownMove ?? '') },
    backupStorage: capacity && capacity.available !== null ? { freeBytes: capacity.available } : undefined,
    dns: { mode: options.dnsMode, records },
  };
  const result = evaluateMove(facts, { envRewrite: options.envRewrite });
  if (options.dnsMode === 'manual' && records.some(record => cloudflareProxied(record.value))) {
    result.details.checks.push({ id: 'dns', status: 'warn', title: 'DNS', text: `${domain} is behind Cloudflare's proxy (orange cloud). Public DNS will not show the new server, so after changing the record in Cloudflare you confirm it yourself.`, advanced: true });
    result.details.warnings++; if (result.verdict === 'ready') result.verdict = 'ready-with-notes';
  }
  if (sf.kind !== 'static' && targetFacts && !mailBlocking) {
    const text = `${target.name} has no Docker firewall chain DockNest can use, so the test copy could send email. Pause scheduled mail in your app before the move if that matters.`;
    result.details.checks.push({ id: 'test', status: 'warn', title: 'Email during the test', text, advanced: true });
    result.details.warnings++; if (result.verdict === 'ready') result.verdict = 'ready-with-notes';
  }
  if (domain && !recordValue && result.canStart) {
    result.details.checks.push({ id: 'dns', status: 'block', title: 'DNS', text: `DockNest could not find the IPv4 address of ${target.name} to show in the DNS record.` });
    Object.assign(result, { verdict: 'blocked', canStart: false, sentence: result.details.checks.at(-1).text });
  }
  const plan = { kind: sf.kind, domains: sf.domains, nginxDirectives: sf.nginxDirectives ?? [], web: sf.web ?? null, running: sf.running, networks: sf.networks, portMap: result.details.portMap, healthPath: healthPath(cfg),
    targetAddresses, recordValue, recordValue6, sourceValue, maintenanceDirectory: targetMaintenanceDirectory(site), compose: composeOverride ? sf.compose : null, handPlaced: sf.handPlaced ?? [], volumes: sf.volumes ?? [], mailBlocking, oldAddresses: [source.host, ...(sourceFacts.addresses ?? [])].filter(value => !/^127\.|^::1$/.test(value)), estimateSeconds: estimateTotal(facts, result) };
  return { site, source, target, result, plan, hash: preflightHash(result, options) };
}
async function movePaths(site, source, domains, options) {
  try {
    const { own, viaProxy } = await moveDomains(site.id, source.id);
    await checkDomains([...domains, ...own, ...viaProxy.map(item => item.domain)], { trigger: 'move' });
    const switched = options.dnsMode === 'cloudflare' ? domains[0] : null;
    return { stopping: [...new Set([...domains, ...own])].filter(domain => domain !== switched && !viaProxy.some(item => item.domain === domain && !own.includes(domain))),
      viaProxy: viaProxy.map(item => ({ domain: item.domain, proxy: server(item.serverId)?.name ?? 'another server' })) };
  } catch { return { stopping: domains.filter(domain => !(options.dnsMode === 'cloudflare' && domain === domains[0])), viaProxy: [] }; }
}
function composeAtLeast(text, need) {
  const match = /(\d+)\.(\d+)/.exec(String(text ?? ''));
  return !!match && (Number(match[1]) > need[0] || (Number(match[1]) === need[0] && Number(match[2]) >= need[1]));
}
function estimateTotal(facts, result) {
  const backup = facts.site.timings?.backupSeconds;
  if (!Number.isFinite(backup)) return null;
  return Math.ceil(backup * 2 + (result.details.downtime?.seconds ?? backup) + 120);
}

const MOVE_OPTIONS = ['dnsMode', 'envRewrite', 'askBeforeSwitch'];
export function normaliseOptions(options = {}) {
  const dnsMode = options.dnsMode ?? 'manual';
  if (dnsMode === 'cloudflare' && !cloudflare.available()) throw httpError(400, 'Connect Cloudflare in Settings first, or choose "I\'ll change DNS myself".');
  if (!['manual', 'cloudflare'].includes(dnsMode)) throw httpError(400, 'Unknown DNS choice.');
  const envRewrite = [...new Set((options.envRewrite ?? []).map(String))].filter(key => /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(key)).sort();
  return Object.fromEntries(Object.entries({ dnsMode, envRewrite, askBeforeSwitch: !!options.askBeforeSwitch }).filter(([key]) => MOVE_OPTIONS.includes(key)));
}

function refuseCovered(siteId, targetServerId) {
  const { site } = siteInfo(siteId), conflict = coverageConflict(targetServerId, site.config, { exceptSiteId: site.id });
  if (conflict) throw httpError(409, conflict.error, { code: conflict.code });
}
export async function previewMove({ siteId, targetServerId, options: raw }, actor) {
  refuseCovered(siteId, targetServerId);
  const options = normaliseOptions(raw);
  const preview = await previewFacts(siteId, targetServerId, options);
  preview.plan.dnsMode = options.dnsMode;
  const moveId = id(), at = now();
  transaction(() => {
    const active = db.prepare("SELECT id,state FROM site_moves WHERE site_id=? AND state NOT IN ('rolled_back','cancelled','failed','switched_back','cleaned')").get(siteId);
    if (active && active.state !== 'draft') throw httpError(409, 'This app is already being moved. Open the move to follow it or cancel it first.', { moveId: active.id });
    if (active) db.prepare("UPDATE site_moves SET state='cancelled',finished_at=?,updated_at=? WHERE id=?").run(at, at, active.id);
    if (preview.source.id !== preview.target.id) db.prepare("INSERT INTO site_moves(id,site_id,source_server_id,target_server_id,state,options,preflight,preflight_hash,actor,created_at,updated_at) VALUES(?,?,?,?,'draft',?,?,?,?,?,?)")
      .run(moveId, siteId, preview.source.id, preview.target.id, JSON.stringify(options), JSON.stringify({ result: preview.result, plan: preview.plan }), preview.hash, actor, at, at);
    audit(actor, 'move.preview', siteId, { move: moveId, target: targetServerId, verdict: preview.result.verdict });
  });
  return previewView(preview.source.id === preview.target.id ? null : moveId, preview);
}
export function previewView(moveId, { result, plan, hash, target, site }) {
  const checks = result.details.checks;
  return {
    id: moveId, siteId: site.id, targetServerId: target.id, ok: result.canStart, mailBlocked: !!plan.mailBlocking, verdict: result.verdict, sentence: result.sentence,
    needsMoveAnyway: !!result.needsMoveAnyway, needsOwnershipCheck: !!result.needsOwnershipCheck, estimateSeconds: plan.estimateSeconds, downtimeSeconds: result.details.downtime?.seconds ?? null,
    downtimeText: result.details.downtime?.text ?? null, undoDays: RETENTION_DAYS, preflightHash: hash,
    blockers: checks.filter(item => item.status === 'block').map(item => item.text),
    warnings: checks.filter(item => item.status === 'warn').map(item => ({ id: item.id, text: item.text, advanced: !!item.advanced, requiresConfirmation: !!item.requiresConfirmation, requiresAcknowledgement: !!item.requiresAcknowledgement })),
    advanced: {
      ports: result.details.portMap.map(({ from, to, containerPort, protocol, hostIp }) => ({ from, to, containerPort, protocol, hostIp, changed: from !== to })),
      nginx: { file: plan.domains.length ? `/etc/nginx/conf.d/docknest-${site.id}.conf` : null, notCopied: plan.nginxDirectives ?? [] },
      envKeys: result.details.env.map(({ key, where, kind, masked, rewrite }) => ({ key, where, kind, masked, rewrite })),
      dns: { mode: plan.dnsMode ?? 'manual', record: plan.domains.length && plan.recordValue ? { type: 'A', name: plan.domains[0], value: plan.recordValue } : null, cloudflareAvailable: cloudflare.available() },
      deployMethod: plan.compose ? 'compose-override' : plan.kind === 'static' ? 'files' : 'docker-create',
      tests: { http: plan.domains.length && plan.web ? { host: plan.domains[0], path: plan.healthPath } : null,
        mailBlocking: { blocked: !!plan.mailBlocking, method: plan.mailBlocking ? 'firewall' : 'none', text: plan.kind === 'static' ? 'A static website sends no email.' : plan.mailBlocking ? 'Outgoing email (ports 25, 465 and 587) from the test copy is blocked by the new server\'s firewall.' : 'DockNest cannot block outgoing email on the new server, so the test copy could send email.' },
        note: 'The test copy runs your real app on a copy of your data. Scheduled jobs and webhooks may run once.' },
      checks: checks.map(({ id: checkId, status, title, text }) => ({ id: checkId, status, title, text })),
    },
  };
}

function refuseWhileInstalling(move) {
  for (const serverId of [move.source_server_id, move.target_server_id]) {
    if (installActive(serverId)) throw httpError(409, `DockNest is installing software on ${server(serverId)?.name ?? 'a server'} for this move. Start the move when the install has finished.`, { code: 'INSTALL_RUNNING' });
    if (launchActive(serverId) || launchHeld(serverId)) throw httpError(409, `DockNest is launching a new site on ${server(serverId)?.name ?? 'a server'}. Start the move when the launch has finished.`, { code: 'LAUNCH_RUNNING' });
  }
}
export async function startMove(moveId, { preflightHash: reviewed, moveAnyway = false, ownershipChecked = false }, actor) {
  const move = loadMove(moveId);
  if (!move) throw httpError(404, 'Move not found.');
  if (move.state !== 'draft') throw httpError(409, 'This move has already started.');
  refuseWhileInstalling(move);
  refuseCovered(move.site_id, move.target_server_id);
  if (Date.parse(move.created_at) + DRAFT_TTL_MS < Date.now()) throw httpError(409, 'This check is more than an hour old. Press Save changes to check again.');
  const preview = await previewFacts(move.site_id, move.target_server_id, move.options);
  preview.plan.dnsMode = move.options.dnsMode;
  if (!preview.result.canStart) throw httpError(409, preview.result.sentence, { code: 'PREFLIGHT_CHANGED', preview: previewView(move.id, preview) });
  if (reviewed !== move.preflight_hash || preview.hash !== move.preflight_hash) throw httpError(409, 'Something changed since you reviewed this move. Press Save changes to check again.', { code: 'PREFLIGHT_CHANGED', preview: previewView(move.id, preview) });
  if (preview.result.needsMoveAnyway && moveAnyway !== true) throw httpError(409, 'This move has a long downtime. Confirm with Move anyway to start it.', { code: 'MOVE_ANYWAY_REQUIRED' });
  if (preview.result.needsOwnershipCheck && ownershipChecked !== true) throw httpError(409, 'Check the owner and file permission notes, then confirm "I checked these" to start this move.', { code: 'OWNERSHIP_CHECK_REQUIRED' });
  transaction(() => {
    const current = loadMove(moveId);
    if (current.state !== 'draft') throw httpError(409, 'This move has already started.');
    refuseWhileInstalling(current);
    if (heldByPerson(current.site_id) || maintenanceActive(current.site_id)) throw httpError(409, 'Turn maintenance off before moving this app.');
    const started = applyTransition({ ...current, preflight: { result: preview.result, plan: preview.plan, moveAnyway: !!moveAnyway } }, 'queued', now());
    saveMove(started);
    const insert = db.prepare('INSERT INTO site_move_steps(move_id,step,attempt,state,started_at,finished_at,resources,result) VALUES(?,?,?,?,?,?,?,?)');
    for (const step of initialSteps(moveId, move.options)) {
      const row = !preview.plan.domains.length && ['switch_dns', 'verify_dns', 'certificate'].includes(step.step) ? skipStep(step, 'The site has no domain.', now()) : step;
      insert.run(row.move_id, row.step, row.attempt, row.state, row.started_at, row.finished_at, JSON.stringify(row.resources), JSON.stringify(row.result));
    }
    audit(actor, 'move.start', move.site_id, { move: moveId, target: move.target_server_id, moveAnyway: !!moveAnyway, ownershipChecked: !!ownershipChecked });
  });
  return moveView(moveId);
}

export function cancelMove(moveId, actor) {
  return transaction(() => {
    const move = loadMove(moveId);
    if (!move) throw httpError(404, 'Move not found.');
    const decision = cancelDecision(move, loadSteps(move));
    if (!decision.allowed) throw httpError(409, decision.reason);
    if (move.state === 'draft' || move.state === 'queued') transition(move, 'cancelled', { cancel_requested: true });
    else saveMove({ ...move, cancel_requested: true, updated_at: now() });
    audit(actor, 'move.cancel', move.site_id, { move: moveId });
    return moveView(moveId);
  });
}

export async function continueMove(moveId, gate, actor, { confirmed = false } = {}) {
  const move = loadMove(moveId);
  if (!move) throw httpError(404, 'Move not found.');
  if (move.state !== 'waiting' || move.waiting_for !== gate) throw httpError(409, 'This move is not waiting for that.');
  if (gate === 'dns') {
    const check = await dnsCheck(move);
    if (!check.ok && !(confirmed && check.proxied)) { recordDnsCheck(move, check); throw httpError(409, check.proxied ? check.reason : `${move.preflight.plan.domains[0]} does not point to the new server yet. ${check.reason}`, check.proxied ? { code: 'DNS_PROXIED' } : {}); }
  }
  passGate(move, gate);
  audit(actor, 'move.continue', move.site_id, { move: moveId, gate });
  return moveView(moveId);
}
function passGate(move, gate) {
  transaction(() => {
    const current = loadMove(move.id), steps = loadSteps(current);
    const { move: next, step } = answerGate(current, steps, gate, now(), gate === 'dns' ? { verifiedAt: now() } : {});
    saveMove(next); saveStep(step);
  });
}
const dnsCheck = move => move.options.dnsMode === 'cloudflare' ? cloudflare.pointsAt(move.preflight.plan.domains[0], move.preflight.plan.recordValue) : checkDns(move.preflight.plan.domains[0], move.preflight.plan.targetAddresses);
function recordDnsCheck(move, check) {
  const step = loadSteps(move).find(item => item.step === 'verify_dns');
  if (step?.state === 'pending') saveStep({ ...step, result: { ...step.result, lastCheckAt: now(), lastCheck: check.reason ?? 'ok', proxied: !!check.proxied } });
}
export const DNS_WAIT_HOURS = 48;
function markDnsWait(moveId) {
  const move = loadMove(moveId), step = loadSteps(move).find(item => item.step === 'verify_dns');
  if (step?.state === 'pending') saveStep({ ...step, result: { ...step.result, waitingSince: now() } });
}

const LABELS = { retire_old: 'Disable old copy', sb_stop_new: 'Stop the new copy', sb_start_old: 'Start the old copy', sb_dns: 'Switch DNS back', sb_finalize: 'Finish switching back', sb_keep_new: 'Start the new copy again', remove_old: 'Remove old copy', preflight: 'Check both servers', backup: 'Fresh backup', deploy_test: 'Copy to the new server', test: 'Test the copy', await_switch: 'Ready to switch', final_sync: 'Final copy', deploy_final: 'Start on the new server', switch_dns: 'Switch DNS', verify_dns: 'Wait for DNS', certificate: 'Certificate', finalize: 'Finish' };
export function publicState(move) {
  switch (move.state) {
    case 'waiting': return move.waiting_for === 'dns' ? 'waiting_dns' : 'waiting_switch';
    case 'rolling_back': return move.cancel_requested ? 'cancelling' : 'rolling_back';
    case 'recovery_required': return 'needs_attention';
    case 'completed': case 'retention_expired': return 'done';
    default: return move.state;
  }
}
const BUTTONS = [['Try again', actions => actions.resolve.includes('retry')], ['Undo', actions => actions.resolve.includes('undo')], ['Switch back', actions => actions.switchBack], ['Disable old copy', actions => actions.disableOldCopy], ['Remove old copy', actions => actions.removeOldCopy]];
function onlyOffered(text, actions, copyRuns) {
  const kept = text.split(/(?<=[.!?]) (?=[A-Z])/).filter(sentence => !(!copyRuns && sentence.startsWith('The app already runs on')) && BUTTONS.every(([label, offered]) => !sentence.includes(label) || offered(actions))).join(' ');
  const choices = BUTTONS.slice(0, 3).filter(([, offered]) => offered(actions)).map(([label]) => label);
  return kept === text ? text : `${kept}${choices.length ? ` Choose ${choices.join(' or ')}.` : ''}`.trim();
}
const oldServerChoice = (move, steps, source) => ({ 'leave-stopped': ` If ${source} is gone for good, choose End move, app stays off.` })[withoutOldServer(move, steps)] ?? (withoutOldServer(move, steps) ? ` If ${source} is gone for good, choose Finish without the old server${nameUsedUp(steps) ? ' and type the app name again' : ''}.` : '');
function statusLine(move, steps, names, actions) {
  const { site, source, target } = names, record = dnsRecord(move);
  const running = steps.find(step => step.state === 'running'), keptCopy = move.preflight.copyMissing ? '' : ` The stopped copy stays on ${target}.`;
  switch (move.state) {
    case 'draft': return move.preflight.result.sentence;
    case 'queued': return `Starting the move of ${site} to ${target}.`;
    case 'waiting': return move.waiting_for === 'dns' ? `Change the DNS record: ${record.type} ${record.name} -> ${record.value}. DockNest checks every minute and finishes by itself.` : `The copy on ${target} works. Press Switch now when you are ready for ${move.preflight.result.details.downtime?.text ?? 'a short'} downtime.`;
    case 'rolling_back': return undoWait(move, steps, names) ?? (move.preflight.appStopped ? `${whereItRuns(move, names)} DockNest stops the copy on ${target} and keeps it there.` : move.cancel_requested ? `Cancelling. DockNest is undoing the move; ${site} stays on ${source}.` : `Something went wrong, so DockNest is undoing the move. ${site} stays on ${source}.`);
    case 'recovery_required': return onlyOffered(move.error ?? 'This move needs your decision.', actions, copyRuns(steps)) + oldServerChoice(move, steps, source) + (db.prepare(`SELECT ${MOVE_HOLDS_OLD('?')} AS held`).get(move.id).held ? ` Other jobs on ${source} wait for your choice, for up to 6 hours.` : '');
    case 'switching_back': return stepOf(steps, KEEP_STEP) ? `Starting ${site} on ${target} again.` : stepOf(steps, 'sb_stop_new').state === 'skipped' ? `Switching back: ${site} starts again on ${source}. DockNest could not stop the copy on ${target}.` : `Switching back: ${site} starts again on ${source}; the copy on ${target} is stopped and kept.`;
    case 'switched_back': if (move.preflight.copyLeft) return `Switched back. ${site} runs on ${source} again.${record && move.options.dnsMode !== 'cloudflare' ? ` Change the DNS record back: ${record.type} ${record.name} -> ${record.value}.` : ''} The copy on ${target} was not stopped: it may still run there. Stop it there by hand.${nameList(copyOnTarget(move, steps))}`; return move.options.dnsMode === 'cloudflare' ? `Switched back. ${site} runs on ${source} again and its DNS record points there.${keptCopy}` : `Switched back. ${site} runs on ${source} again.${record ? ` Change the DNS record back: ${record.type} ${record.name} -> ${record.value}.` : ''}${keptCopy}`;
    case 'cleaned': if (move.preflight.forgotten) return `Done. ${site} runs on ${target}. DockNest did not stop or remove the old copy on ${source}: it may start again when that server returns. Remove it there by hand.${nameList(copyOnTarget(move, steps))}`; return `Done. ${site} runs on ${target}; the old copy on ${source} was removed${oldDataText({ ...move.preflight.removed, ...stepOf(steps, REMOVE_STEP)?.result }, source)}`;
    case 'completed': case 'retention_expired': if (!move.preflight.oldCopyRunning) return move.state === 'completed' ? `Done. ${site} now runs on ${target}. The old copy on ${source} is kept, stopped, until ${move.retain_until?.slice(0, 10)}.` : `Done. The old copy of ${site} on ${source} has been kept for ${RETENTION_DAYS} days. Decide whether to remove it.`; return `Done. ${site} now runs on ${target}. Warning: ${source} could not be reached, so the old copy there was not stopped and may start again. When ${source} is back, press Disable old copy.${canForgetOldCopy(move, steps) ? ` If ${source} is gone for good, choose Forget the old copy.` : ''}`;
    case 'rolled_back': if (move.preflight.copyLeft || move.preflight.appStopped) return endedText(move, steps, names); return `The move was undone. ${site} runs on ${source} as before.${move.error ? ' Reason: ' + move.error : ''}`;
    case 'cancelled': if (move.preflight.copyLeft || move.preflight.appStopped) return endedText(move, steps, names); return `Cancelled. ${site} stays on ${source}.`;
    case 'failed': return `The move stopped before changing anything. ${move.error ?? ''}`.trim();
    default: {
      if (!running) return `Moving ${site} to ${target}.`;
      const text = { preflight: `Checking ${source} and ${target}.`, backup: `Taking a fresh backup of ${site}.`, deploy_test: `Copying ${site} to ${target}. ${site} stays online.`, test: `Testing the copy on ${target}.`, final_sync: `Final copy: ${site} shows its maintenance page for ${move.preflight.result.details.downtime?.text ?? 'a short time'}.`, deploy_final: `Starting ${site} on ${target}.`, certificate: `Setting up the certificate on ${target}.`, finalize: 'Finishing the move.' };
      return text[running.step] ?? `Moving ${site} to ${target}.`;
    }
  }
}
const onlyRemovalLeft = (move, steps) => rollbackPlan(move, steps).every(item => item.undo === 'move-undo');
const removalWaits = (move, steps) => move.state === 'rolling_back' && steps.some(step => step.resources.waitsForServer) && onlyRemovalLeft(move, steps);
const folderName = path => path.split('/').filter(Boolean).at(-1);
function copyOnTarget(move, steps, show = folderName) {
  const deployed = ['deploy_test', 'deploy_final'].map(name => stepOf(steps, name).resources), config = JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(move.site_id)?.config ?? '{}');
  const containers = deployed.flatMap(item => item.containers ?? []), paths = deployed.flatMap(item => item.paths ?? []);
  return {
    containers: [...new Set(containers.length ? containers : (config.containers ?? []).filter(name => !/^[0-9a-f]{12,64}$/.test(name)))],
    folders: [...new Set((paths.length ? paths : [config.documentRoot ?? '']).map(show).filter(Boolean))],
  };
}
const nameList = ({ containers, folders }) => `${containers.length ? ` Containers: ${containers.join(', ')}.` : ''}${folders.length ? ` Folders: ${folders.join(', ')}.` : ''}`;
const shortList = (label, items) => (items?.length ? ` ${label}: ${items.slice(0, 10).join(', ')}${items.length > 10 ? ` and ${items.length - 10} more` : ''}.` : '');
function oldDataText(removed, source) {
  const gone = shortList('Deleted folders', removed.paths) + shortList('Deleted volumes', removed.volumes), left = shortList('Kept folders', removed.kept) + shortList('Kept volumes', removed.keptVolumes) + shortList('Possibly incomplete', removed.partlyDeleted);
  if (removed.dataUnknown) return `. Its containers were already gone, so DockNest could not tell which data belonged to the app. Check ${source} by hand.${gone}${left}`;
  if (removed.stopped && left) return `. An earlier try already deleted a part of its data. The rest stays on ${source}.${gone}${left}`;
  if (removed.dataKept !== false) return ', its data folders were kept.';
  if (left) return `. ${removed.leftOutUnknown ? `DockNest could not read what the backups of this move left out, so it kept ${gone ? 'the rest of the data' : 'the data'} on ${source}.` : `Some of its data stays on ${source}, because it may hold something that was not moved, or something else may use it.`} Check it before you delete anything there by hand.${removed.leftOutUnknown ? gone : ''}${left}`;
  return gone ? ' with its data.' : `. DockNest found no data to delete there. If the app kept data on ${source}, check it by hand.`;
}
function movedData(move) {
  const manifests = [move.final_backup_id, move.backup_id].map(backupId => {
    try { return JSON.parse(db.prepare('SELECT manifest FROM backups WHERE id=?').get(backupId)?.manifest); } catch { return null; }
  });
  const lists = manifests.map(manifest => {
    const whole = manifest?.kind === 'static' ? typeof manifest.documentRoot === 'string' : Array.isArray(manifest?.containers), excluded = manifest?.excludedPaths === undefined ? excludedFrom(manifest) : manifest.excludedPaths;
    return whole && Array.isArray(excluded) && excluded.every(item => typeof item?.path === 'string' && item.path.startsWith('/')) ? excluded.map(item => item.path) : null;
  });
  return { leftOut: lists[0] && [...new Set([...lists[0], ...lists[1] ?? []])], documentRoots: [...new Set(manifests.map(manifest => manifest?.documentRoot).filter(root => typeof root === 'string'))] };
}
const keptCopyText = (move, steps, target) => {
  const { containers, folders } = copyOnTarget(move, steps, path => path), volumes = (move.preflight.plan.volumes ?? []).map(volume => volume.name);
  const off = [...(containers.length ? ['the automatic restart of its containers is off'] : []), ...(move.preflight.copyMaintenance ? ['its maintenance page is on'] : [])].join(' and ');
  return ` The copy on ${target} is stopped and kept, because it may hold the newest data.${off ? ` ${off[0].toUpperCase()}${off.slice(1)}.` : ''} DockNest does not remove it: start or remove it there by hand.${nameList({ containers, folders })}${volumes.length ? ` Volumes: ${volumes.join(', ')}.` : ''}`;
};
const whereItRuns = (move, { site, source }) => move.preflight.appStopped ? `${site} does not run: DockNest could not start it on ${source}. When that server is back, start the app there by hand, or restore its newest backup to another server.` : `${site} runs on ${source}.`;
const endedText = (move, steps, names) => whereItRuns(move, names) + (move.preflight.copyStopped ? keptCopyText(move, steps, names.target) : move.preflight.copyLeft ? ` DockNest did not remove the copy on ${names.target}: it may still exist there and may start again when that server returns. Remove it there by hand.${nameList(copyOnTarget(move, steps))}` : '');
function undoWait(move, steps, names) {
  const { site, source, target } = names, changedKey = steps.some(step => step.resources.waitsForServer && step.resources.hostKeyRejected);
  if (removalWaits(move, steps)) return `${whereItRuns(move, names)} ${changedKey ? `${target} answers with a different host key, so DockNest does not connect to it and the copy there stays.` : `DockNest cannot reach ${target}; it ${move.preflight.appStopped ? 'stops' : 'removes'} the copy there as soon as that server answers.`}${copyMayRun(move, steps) ? ' Until then the copy may still be running there and may send mail or run scheduled jobs.' : ''} If ${target} is gone for good${changedKey ? ' or was installed again' : ''}, choose Finish without the new server.`;
  const job = moveJob(move.id);
  if (job?.status !== 'move_queued') return null;
  if (JSON.parse(job.details).undo !== 'resume-source' && jobNeedsRecovery(job.id)) return `A job of ${site} stopped partway. Open Jobs and use Review recovery on it; DockNest then ${move.preflight.appStopped ? 'stops' : 'removes'} the copy on ${target}.`;
  if (JSON.parse(job.details).undo !== 'resume-source') return steps.find(step => step.step === 'final_sync').state === 'undone' ? `${move.preflight.appStopped ? `${whereItRuns(move, names)} DockNest stops` : `${site} runs on ${source} again. DockNest removes`} the copy on ${target} as soon as that server is free.` : null;
  if (jobNeedsRecovery(job.id)) return `${site} may be stopped on ${source}: a job of this app stopped partway, so DockNest cannot tell whether starting it is safe. Open Jobs and use Review recovery on it; DockNest then starts ${site} again.${oldServerChoice(move, steps, source)}`;
  return `${site} is stopped on ${source}. DockNest starts it again as soon as ${cleanupHeld(move.source_server_id) ? 'the cleanup of that server ends' : 'no other job runs on that server'}.`;
}
function dnsRecord(move) {
  const plan = move.preflight.plan, back = ['switching_back', 'switched_back'].includes(move.state);
  const value = back ? plan.sourceValue : plan.recordValue;
  return plan.domains?.length && value ? { type: 'A', name: plan.domains[0], value } : null;
}
export function moveView(moveId) {
  const move = loadMove(moveId);
  if (!move) throw httpError(404, 'Move not found.');
  const steps = move.state === 'draft' ? [] : loadSteps(move);
  const site = db.prepare('SELECT name FROM sites WHERE id=?').get(move.site_id)?.name ?? 'The site';
  const names = { site, source: server(move.source_server_id)?.name ?? 'the old server', target: server(move.target_server_id)?.name ?? 'the new server' };
  const finished = steps.filter(step => ['done', 'skipped'].includes(step.state)).length;
  const decision = isTerminal(move.state) ? { allowed: false } : cancelDecision(move, steps), draft = move.state === 'draft';
  const actions = {
    cancel: !!decision.allowed && !move.cancel_requested, switchBack: canSwitchBack(move, steps), dnsProxied: !!steps.find(step => step.step === 'verify_dns')?.result.proxied,
    removeOldCopy: isFinished(move) && !move.preflight.oldCopyRunning && !removing(steps), disableOldCopy: isFinished(move) && !!move.preflight.oldCopyRunning, forgetOldCopy: canForgetOldCopy(move, steps), askRemoveOldCopy: move.state === 'retention_expired' && !move.preflight.oldCopyRunning,
    resolve: draft ? [] : [...(move.state === 'recovery_required' ? [...(nameUsedUp(steps) ? [] : ['retry']), ...(wentLive(move, steps) || backStarted(steps) ? [] : ['undo'])] : []), ...(withoutOldServer(move, steps) ? ['finish-without-old-server'] : []), ...(removalWaits(move, steps) ? ['finish-without-new-server'] : [])],
    undoNeedsName: !draft && undoNeedsName(move, steps),
  };
  return {
    id: move.id, siteId: move.site_id, siteName: site, sourceServerId: move.source_server_id, sourceName: names.source, targetServerId: move.target_server_id, targetName: names.target,
    state: publicState(move), engineState: move.state, waitingFor: move.waiting_for, statusLine: statusLine(move, steps, names, actions),
    progress: steps.length ? Math.round(finished / steps.length * 100) : 0, cancelable: actions.cancel, cancelLabel: decision.label ?? null,
    removalWaits: removalWaits(move, steps), copyOnTarget: removalWaits(move, steps) ? copyOnTarget(move, steps) : null, oldCopy: canForgetOldCopy(move, steps) ? copyOnTarget(move, steps) : null, oldCopyForgotten: !!move.preflight.forgotten, withoutOldServer: draft ? null : withoutOldServer(move, steps), appStopped: !!move.preflight.appStopped,
    stopReason: actions.undoNeedsName ? stepOf(steps, 'final_sync').result.stopReason || null : null,
    dnsMode: move.options.dnsMode, mailBlocked: !!move.preflight.plan.mailBlocking,
    actions,
    dns: dnsRecord(move), downtimeText: move.preflight.result.details.downtime?.text ?? null, error: move.error ? onlyOffered(move.error, actions, copyRuns(steps)) : null,
    steps: steps.map(step => ({ step: step.step, label: LABELS[step.step] ?? step.step, state: step.state, startedAt: step.started_at, finishedAt: step.finished_at, result: publicResult(step.result) })),
    createdAt: move.created_at, updatedAt: move.updated_at, switchedAt: move.switched_at, retainUntil: move.retain_until, finishedAt: move.finished_at,
  };
}
const publicResult = result => Object.fromEntries(Object.entries(result ?? {}).filter(([key]) => ['error', 'status', 'skipped', 'mailBlocked', 'ports', 'http', 'lastCheck', 'lastCheckAt', 'record', 'backupId', 'undoError', 'command', 'reason', 'dataKept', 'volumes', 'paths', 'kept', 'keptVolumes', 'partlyDeleted', 'stopped', 'dataUnknown', 'leftOutUnknown', 'proxied', 'waitingSince'].includes(key)));
export function listMoves() {
  if (!tableReady()) return [];
  return db.prepare("SELECT id FROM site_moves WHERE state NOT IN ('draft','rolled_back','cancelled','failed','switched_back','cleaned') ORDER BY created_at DESC LIMIT 100").all().map(row => moveView(row.id));
}

const INLINE_RUN = new Set(['backup', 'final_sync', 'switch_dns']);
const POLLED = new Set(['backup', 'final_sync']);
const dnsSchedule = new Map(), returnSchedule = new Map();

export function tickMoves(at = now()) {
  if (!tableReady()) return;
  db.prepare("UPDATE site_moves SET state='cancelled',finished_at=?,updated_at=? WHERE state='draft' AND created_at<?").run(at, at, new Date(Date.parse(at) - DRAFT_TTL_MS).toISOString());
  for (const { id: moveId } of db.prepare("SELECT id FROM site_moves WHERE state NOT IN ('draft','rolled_back','cancelled','failed','switched_back','cleaned')").all()) {
    try { advance(moveId, at); } catch (error) { console.error(`Move ${moveId} could not advance: ${error.code ?? error.name}`); }
  }
}
function advance(moveId, at) {
  for (let guard = 0; guard < 12; guard++) {
    const move = loadMove(moveId), steps = loadSteps(move);
    if (move.state === 'switching_back') { const next = nextSwitchBack(steps); if (next) ensureJob(move, switchBackUndo(next)); return; }
    if (isFinished(move) && steps.some(step => [REMOVE_STEP, RETIRE_STEP].includes(step.step) && ['pending', 'running'].includes(step.state))) { ensureJob(move); return; }
    claimBothServers(move, steps);
    if (settleQueued(move, steps) || enforcePolledLimit(move, steps)) continue;
    const action = nextAction(move, steps, { now: at });
    if (action.type === 'none' || action.type === 'owner') return;
    if (action.type === 'transition') {
      if (action.to === 'completed') return;
      const extra = action.waiting_for ? { waiting_for: action.waiting_for } : {};
      if (action.to === 'recovery_required' && wentLive(move, steps)) {
        const target = server(move.target_server_id)?.name ?? 'the new server', source = server(move.source_server_id)?.name ?? 'the old server';
        extra.error = `${move.error ?? 'A step failed after the switch.'} ${move.preflight.copyMissing ? `The app does not run now. Press Try again when it is back, or Switch back to start the app on ${source} again.` : backStarted(steps) ? 'Switching back stopped partway. Press Try again.' : move.state === 'rolling_back' || move.preflight.copyUnsure || !copyRuns(steps) ? `The copy on ${target} may not run now. Press Try again, or Switch back to start the app on ${source}.` : `The app already runs on ${target}, so DockNest did not undo anything. Press Try again, or Switch back.`}`;
        if (move.state === 'rolling_back') extra.preflight = { ...move.preflight, copyUnsure: true };
      }
      transition(move, action.to, extra);
      if (action.waiting_for === 'dns') markDnsWait(moveId);
      continue;
    }
    if (action.type === 'wait') {
      if (action.for === 'owner-switch' && !move.options.askBeforeSwitch) { passGate(move, 'owner-switch'); continue; }
      if (action.for === 'dns') {
        const since = steps.find(step => step.step === 'verify_dns')?.result.waitingSince ?? move.updated_at;
        if (Date.now() - Date.parse(since) > DNS_WAIT_HOURS * 3600000 * moveLimits.scale) {
          const domain = move.preflight.plan.domains[0], target = server(move.target_server_id)?.name ?? 'the new server';
          transition(move, 'recovery_required', { error: `${domain} still does not point to ${target} after ${DNS_WAIT_HOURS} hours. Check the DNS record, then press Try again, or Switch back to run the site on the old server again.` });
          return;
        }
        scheduleDnsCheck(move);
      }
      return;
    }
    if (action.type === 'run' && INLINE_RUN.has(action.step) && !(action.step === 'switch_dns' && move.options.dnsMode === 'cloudflare')) { if (runInline(move, steps, action.step)) continue; return; }
    if (action.type === 'recover' && POLLED.has(action.step)) { if (pollBackupStep(move, steps, action.step)) continue; return; }
    if (action.type === 'undo' && action.undo === 'remove-certificate-block') { saveStep(undoneStep(steps.find(step => step.step === action.step), { note: 'Removed with the nginx file.' }, now())); continue; }
    if (action.undo === 'move-undo' && stepOf(steps, action.step).resources.waitsForServer) { watchForServer(move, action.step); return; }
    ensureJob(move, action.undo);
    if (action.undo === 'resume-source' && jobNeedsRecovery(moveJob(move.id).id)) watch(move, () => oldServerStatus(move));
    return;
  }
}
const moveJob = moveId => db.prepare("SELECT id,status,created_at,details FROM jobs WHERE type='site-move' AND json_extract(details,'$.moveId')=? AND status IN ('move_queued','move_running')").get(moveId);
const bothServers = move => ({ sourceServerId: move.source_server_id, targetServerId: move.target_server_id });
const nextSwitchBack = steps => stepOf(steps, KEEP_STEP) ?? steps.find(step => SWITCH_BACK_STEPS.includes(step.step) && ['pending', 'running'].includes(step.state));
const switchBackUndo = step => (step.step === 'sb_start_old' ? 'resume-source' : undefined);
function claimBothServers(move, steps) {
  const step = stepOf(steps, 'final_sync');
  if (step.state === 'running') db.prepare("UPDATE jobs SET details=json_set(COALESCE(details,'{}'),'$.sourceServerId',?,'$.targetServerId',?) WHERE id=? AND status='queued' AND json_extract(details,'$.sourceServerId') IS NULL").run(move.source_server_id, move.target_server_id, step.resources.jobId ?? '');
}
function watchForServer(move, name) {
  watch(move, async () => {
    if (!(await serversIdle(move, [move.target_server_id])) || loadMove(move.id).state !== 'rolling_back') return;
    const step = stepOf(loadSteps(move), name);
    saveStep({ ...step, resources: { ...step.resources, waitsForServer: false } });
  });
}
function watch(move, probe) {
  const entry = returnSchedule.get(move.id) ?? { next: 0, busy: false };
  if (entry.busy || Date.now() < entry.next) return;
  entry.busy = true; returnSchedule.set(move.id, entry);
  probe()
    .catch(() => {})
    .finally(() => { entry.busy = false; entry.next = Date.now() + 60000; });
}
function ensureJob(move, undo) {
  const servers = undo === 'resume-source' ? { undo, targetServerId: move.source_server_id } : undo === 'move-undo' ? { undo, targetServerId: move.target_server_id } : bothServers(move);
  const job = moveJob(move.id), details = JSON.stringify({ moveId: move.id, ...servers });
  if (job) { if (job.details !== details) db.prepare("UPDATE jobs SET details=? WHERE id=? AND status='move_queued'").run(details, job.id); return; }
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'site-move','move_queued','queued',?,?)").run(id(), move.site_id, now(), details);
}
function settleQueued(move, steps) {
  if (move.state !== 'running' || switchStarted(steps)) return false;
  const step = steps.find(item => item.state === 'running'), copying = !!step && POLLED.has(step.step);
  const job = copying ? db.prepare('SELECT id,status,created_at FROM jobs WHERE id=?').get(step.resources.jobId ?? '') : moveJob(move.id);
  if (!['queued', 'move_queued'].includes(job?.status)) return false;
  const stopped = steps.find(item => item.step === 'final_sync').state === 'done', limit = stopped ? QUEUE_LIMITS.stopped : QUEUE_LIMITS.online;
  const cancelled = copying && move.cancel_requested;
  if (!cancelled && (Date.now() - Date.parse(job.created_at) < limit * 1000 * moveLimits.scale || jobClaimable(job.id))) return false;
  const waited = stopped ? `${limit / 60} minutes` : `${limit / 3600} hours`, names = [move.source_server_id, move.target_server_id].map(serverId => server(serverId).name).join(' and ');
  const error = cancelled ? 'The move was cancelled before this started.' : `${copying ? LABELS[step.step] : 'The next step'} waited more than ${waited} for ${names} to be free, so DockNest stopped the move.`;
  return transaction(() => {
    if (db.prepare("UPDATE jobs SET status='failed',stage='cancelled',finished_at=?,error=? WHERE id=? AND status IN ('queued','move_queued')").run(now(), error, job.id).changes !== 1) return false;
    const unstarted = copying ? { ...step, attempt: step.attempt - 1 } : step;
    if (cancelled) saveStep({ ...unstarted, state: 'pending', started_at: null, resources: {} });
    else if (step) { saveStep(failStep(unstarted, { result: { error } }, now())); saveMove({ ...move, error, updated_at: now() }); }
    else transition(move, rollbackPlan(move, steps).length ? 'rolling_back' : 'failed', { error });
    return true;
  });
}

function runInline(move, steps, name) {
  const step = steps.find(item => item.step === name), plan = move.preflight.plan;
  if (name === 'switch_dns') {
    transaction(() => {
      saveStep(completeStep(beginStep(step, now()), { result: { record: dnsRecord(move) } }, now()));
      saveMove({ ...move, switched_at: now(), updated_at: now() });
      audit('worker', 'move.step.switch_dns', move.site_id, { move: move.id });
    });
    return true;
  }
  if (deploymentHeld(db)) return false;
  let job;
  try { job = enqueueBackup(move.site_id, 'move:' + move.id, { moveId: move.id, keepStopped: name === 'final_sync' && plan.kind !== 'static', ...(name === 'final_sync' ? { servers: bothServers(move) } : {}) }); }
  catch { return false; }
  saveStep({ ...beginStep(step, now()), resources: { jobId: job.id, ...(name === 'final_sync' ? { running: plan.running } : {}) } });
  return false;
}
function pollBackupStep(move, steps, name) {
  const step = steps.find(item => item.step === name), jobId = step.resources.jobId;
  const job = jobId && db.prepare('SELECT status,error FROM jobs WHERE id=?').get(jobId);
  if (!job) { saveStep(failStep(step, { result: { error: 'The backup for this move was not found.' } }, now())); return true; }
  if (['queued', 'running'].includes(job.status)) return false;
  const backup = db.prepare('SELECT id FROM backups WHERE job_id=? AND verified=1').get(jobId);
  if (job.status === 'completed' && backup) {
    transaction(() => {
      saveStep(completeStep(step, { result: { backupId: backup.id } }, now()));
      saveMove({ ...move, [name === 'backup' ? 'backup_id' : 'final_backup_id']: backup.id, updated_at: now() });
      audit('worker', 'move.step.' + name, move.site_id, { move: move.id, backupId: backup.id });
    });
    return true;
  }
  const refused = job.status === 'failed' && step.resources.refused;
  const error = refused ? `The final copy did not start, and the app still runs on ${server(move.source_server_id).name}. ${refused}` : job.status === 'recovery_required' ? 'The final copy stopped partway. Resolve the backup job on the Jobs page; then DockNest restarts the old app.' : 'The backup did not finish, so nothing was changed.';
  transaction(() => { saveStep(failStep(refused ? { ...step, attempt: step.attempt - 1 } : step, { result: { error } }, now())); saveMove({ ...move, error, updated_at: now() }); });
  return true;
}
function enforcePolledLimit(move, steps) {
  const step = steps.find(item => item.state === 'running' && POLLED.has(item.step));
  const limit = step && stepDefinition(move.options, step.step)?.limitSeconds;
  const job = limit && db.prepare("SELECT started_at FROM jobs WHERE id=? AND status='running'").get(step.resources.jobId ?? '');
  if (!job?.started_at || Date.now() - Date.parse(job.started_at) < limit * 1000 * moveLimits.scale) return false;
  const error = `${LABELS[step.step]} took longer than ${Math.round(limit / 60)} minutes, so DockNest stopped the move and undoes it.`;
  transaction(() => { saveStep(failStep(step, { result: { error } }, now())); saveMove({ ...move, error, updated_at: now() }); });
  return true;
}
function scheduleDnsCheck(move) {
  const entry = dnsSchedule.get(move.id) ?? { next: 0, count: 0, busy: false };
  if (entry.busy || Date.now() < entry.next) return;
  entry.busy = true; dnsSchedule.set(move.id, entry);
  dnsCheck(move)
    .then(check => { if (check.ok) passGate(move, 'dns'); else recordDnsCheck(move, check); })
    .catch(() => {})
    .finally(() => { entry.busy = false; entry.count++; entry.next = Date.now() + (entry.count < 20 ? 15000 : 60000); });
}

jobRunners['site-move'] = executeMoveJob;
captureHooks.beforeStop = async ({ moveId }) => {
  const move = loadMove(moveId);
  try { await remote(server(move.target_server_id), onCopy(move, 'deploy-status', { checkRemoval: true }), AbortSignal.timeout(300000 * moveLimits.scale)); }
  catch (error) {
    const refused = plain(error), step = stepOf(loadSteps(move), 'final_sync');
    saveStep({ ...step, resources: { ...step.resources, refused } });
    throw new Error(refused);
  }
};
export async function executeMoveJob(job) {
  const { moveId, undo } = JSON.parse(job.details || '{}');
  let error = null;
  try {
    const move = loadMove(moveId), steps = loadSteps(move);
    const context = contextFor(move, job);
    const extra = move.state === 'switching_back' ? nextSwitchBack(steps)
      : isFinished(move) ? steps.find(step => [REMOVE_STEP, RETIRE_STEP].includes(step.step) && ['pending', 'running'].includes(step.state)) : null;
    const action = nextAction(move, steps), fits = !undo || (extra ? switchBackUndo(extra) : action.undo) === undo;
    if (extra && fits) await withLimit(context, extra.step, 900, () => runOwnerStep(context, extra));
    else if (fits) {
      const limit = stepDefinition(move.options, action.step)?.limitSeconds ?? 600;
      if (action.type === 'run') await withLimit(context, action.step, limit, () => runStep(context, steps.find(step => step.step === action.step)));
      else if (action.type === 'undo') await withLimit(context, action.step, 1800, () => runUndo(context, steps.find(step => step.step === action.step), action.undo), action.undo);
      else if (action.type === 'recover') await withLimit(context, action.step, limit, () => recover(context, steps.find(step => step.step === action.step)));
    }
  } catch (caught) { error = plain(caught); }
  db.prepare("UPDATE jobs SET status=?,stage=?,finished_at=?,error=? WHERE id=? AND status='move_running'").run(error ? 'failed' : 'completed', error ? 'failed' : 'completed', now(), error, job.id);
}
async function withLimit(context, name, seconds, work, undo) {
  let timer;
  const limit = Math.max(seconds, 120) * 1000 * moveLimits.scale, controller = new AbortController();
  context.signal = controller.signal;
  const expired = new Promise(resolve => { timer = setTimeout(() => resolve('expired'), limit); });
  const outcome = await Promise.race([work().then(() => 'done'), expired]).finally(() => clearTimeout(timer));
  if (outcome !== 'expired') return;
  context.abandoned = true;
  controller.abort();
  const within = AbortSignal.timeout(120000 * moveLimits.scale);
  let stopped = false;
  for (let check = 0; check < 12 && !stopped && !within.aborted; check++) { await moveTransport.wait(5000); stopped = await serversIdle(context.move, undefined, within); }
  const { site, source, target } = context;
  const [what, where] = undo === 'resume-source' ? [`Starting ${site.name} again on ${source.name}`, source.name] : undo === 'move-undo' ? [`${context.move.preflight.appStopped ? 'Stopping' : 'Removing'} the copy on ${target.name}`, target.name] : undo === 'revert-dns' ? ['Changing the DNS record back', 'Cloudflare']
    : [LABELS[name] ?? name, ['sb_start_old', 'final_sync', REMOVE_STEP, RETIRE_STEP].includes(name) ? source.name : name === 'finalize' ? `${target.name} and ${source.name}` : target.name];
  const took = `${what} took longer than ${Math.round(limit / 60000) || 1} minutes`;
  transaction(() => {
    const current = loadMove(context.move.id), step = stepOf(loadSteps(current), name);
    if ([REMOVE_STEP, RETIRE_STEP].includes(name)) { failOldCopyStep(current, step, `${took}. Check ${where}, then try it again.`); return; }
    if (isTerminal(current.state) || current.state === 'recovery_required') return;
    if (undo) saveStep(undoFailedStep(step, { undoError: `${took}.` }, now()));
    const steps = loadSteps(current), choices = [...(nameUsedUp(steps) ? [] : ['Try again']), ...(wentLive(current, steps) ? [] : ['Undo']), ...(canSwitchBack({ ...current, state: 'recovery_required' }, steps) ? ['Switch back'] : [])].join(' or ');
    transition(current, 'recovery_required', { error: stopped ? `${took}, so DockNest stopped it. Check ${where}, then choose ${choices}.` : `${took}. DockNest asked ${where} to stop it but cannot confirm it stopped yet; ${choices} becomes possible once it has.` });
  });
}
function failOldCopyStep(move, step, message) {
  saveStep(failStep(step, { result: { error: message } }, now()));
  saveMove({ ...move, error: `The old copy was not ${step.step === REMOVE_STEP ? 'removed' : 'disabled'}. ${message}`, updated_at: now() });
}
function contextFor(move, job) {
  const { site } = siteInfo(move.site_id);
  return { move, job, site, source: server(move.source_server_id), target: server(move.target_server_id), plan: move.preflight.plan };
}
async function runStep(context, step) {
  const { move } = context;
  let current = beginStep(step, now());
  saveStep(current);
  context.current = current;
  try {
    const outcome = await STEPS[step.step](context) ?? {};
    if (context.abandoned) return;
    if (step.step === 'finalize') return;
    current = { ...current, resources: loadSteps(move).find(item => item.step === step.step).resources };
    current = completeStep(current, outcome, now());
    transaction(() => {
      saveStep(current);
      if (step.step === 'deploy_final' && !context.plan.domains.length) saveMove({ ...loadMove(move.id), switched_at: now(), updated_at: now() });
    });
    audit('worker', 'move.step.' + step.step, move.site_id, { move: move.id });
  } catch (error) {
    if (context.abandoned) return;
    const message = plain(error);
    current = { ...current, resources: loadSteps(move).find(item => item.step === step.step).resources };
    transaction(() => { saveStep(failStep(current, { result: { error: message } }, now())); saveMove({ ...foundOldLost(loadMove(move.id), error), error: message, updated_at: now() }); });
    audit('worker', 'move.step.' + step.step + '.failed', move.site_id, { move: move.id });
  }
}
async function runOwnerStep(context, step) {
  const { move } = context;
  let current = step.state === 'running' ? step : beginStep(step, now());
  saveStep(current);
  try {
    const outcome = await OWNER_STEPS[step.step](context, current) ?? {};
    if (context.abandoned) return;
    if (outcome.final) return;
    saveStep(completeStep(current, outcome, now()));
    audit('worker', 'move.step.' + step.step, move.site_id, { move: move.id });
  } catch (error) {
    if (context.abandoned) return;
    const message = plain(error);
    transaction(() => {
      const latest = foundOldLost(loadMove(move.id), error);
      if ([REMOVE_STEP, RETIRE_STEP].includes(step.step)) { failOldCopyStep(latest, current, message); return; }
      saveStep(failStep(current, { result: { error: message } }, now()));
      transition(latest, 'recovery_required', { error: `${step.step === KEEP_STEP ? `${context.site.name} was not started on ${context.target.name} again` : 'Switching back stopped'}: ${message} ${nextTry(context, loadSteps(latest))}` });
    });
  }
}
function nextTry({ source, target }, steps) {
  if (nameUsedUp(steps)) return `Press Switch back to start the app on ${source.name} again.`;
  if (stepOf(steps, 'sb_stop_new').state === 'skipped' && !stepOf(steps, KEEP_STEP)) return `Press Try again when ${target.name} answers, or Switch back and type the app name.`;
  return 'Press Try again.';
}
async function stopCopy({ move, target, signal }, attempts) {
  const journal = resources => { const live = stepOf(loadSteps(move), 'deploy_final'); saveStep({ ...live, resources: { ...live.resources, ...resources } }); };
  if (!copyMayRun(move, loadSteps(move))) return { confirmed: true };
  let reason = '';
  journal({ stopping: true });
  const within = AbortSignal.any([signal, AbortSignal.timeout(STOP_COPY.limitMs)]);
  for (let attempt = 1; attempt <= attempts && !within.aborted; attempt++) {
    if (attempt > 1) await moveTransport.wait(STOP_COPY.waitMs);
    try { await moveTransport.remote(target, onCopy(move, 'move-stop-target', { watchStdin: true }), { keepStdinOpen: true, signal: within }); journal({ stopped: true }); return { confirmed: true }; }
    catch (error) { reason = error.remoteReported ? `${error.message} ` : ''; }
  }
  return { confirmed: false, reason };
}
async function keepCopyStopped({ move, target, signal }) {
  const { present } = await remote(target, { operation: 'deploy-status', moveId: move.id }, signal);
  if (!present) return {};
  const { maintenance } = await remote(target, onCopy(move, 'move-stop-target', { withTestCopy: true }), signal);
  return { copyLeft: true, copyStopped: true, copyMaintenance: !!maintenance };
}
async function runUndo(context, planned, undo) {
  const { move, site, source, target, signal } = context;
  let step = planned;
  try {
    if (undo === 'resume-source') {
      const { confirmed, reason } = await stopCopy(context, step.resources.startAnyway ? 1 : STOP_COPY.attempts);
      if (context.abandoned) return;
      if (!confirmed && !step.resources.startAnyway) {
        const error = `${site.name} is stopped on ${source.name}. DockNest could not confirm that the copy on ${target.name} is stopped, so it did not start ${site.name} by itself. ${reason}Press Try again when ${target.name} answers, or choose Undo to start ${site.name} on ${source.name} now.`;
        transaction(() => { saveStep(undoFailedStep(step, { undoError: error, stopReason: reason.trim() }, now())); saveMove({ ...loadMove(move.id), error, updated_at: now() }); });
        return;
      }
      const { startAnyway, ...resources } = step.resources;
      step = { ...step, resources: { ...resources, resumeAttempted: true } };
      saveStep(step);
    }
    let kept = {};
    if (undo === 'move-undo') kept = move.preflight.appStopped ? await keepCopyStopped(context) : (await remote(target, onCopy(move, 'deploy-teardown'), signal), {});
    else if (undo === 'resume-source') await remote(source, { operation: 'move-resume-source', moveId: move.id, config: site.config, running: step.resources.running ?? [] }, signal);
    else if (undo === 'revert-dns') await cloudflare.revertRecord(step.resources.records ?? []);
    if (context.abandoned) return;
    transaction(() => {
      saveStep(undoneStep(step, { undoneAt: now() }, now()));
      const current = loadMove(move.id);
      saveMove({ ...current, preflight: { ...current.preflight, ...kept } });
    });
    audit('worker', 'move.undo.' + step.step, move.site_id, { move: move.id });
  } catch (error) {
    if (context.abandoned) return;
    if (undo === 'move-undo' && helperDidNotRun(error)) { saveStep({ ...step, resources: { ...step.resources, waitsForServer: true, hostKeyRejected: !!error.hostKeyRejected } }); return; }
    const message = plain(error);
    const plainState = undo === 'resume-source' ? `${site.name} is stopped on ${source.name} and shows its maintenance page. ${message}` : `DockNest could not ${move.preflight.appStopped ? 'stop' : 'remove'} the copy on ${target.name}. ${message}`;
    transaction(() => { saveStep(undoFailedStep(step, { undoError: message }, now())); saveMove({ ...foundOldLost(loadMove(move.id), error), error: plainState, updated_at: now() }); });
  }
}
async function recover(context, interrupted) {
  const { move, target, signal } = context;
  const definition = stepDefinition(move.options, interrupted.step);
  let step = interrupted, observed = 'unknown';
  try {
    if (step.step === 'deploy_test' || step.step === 'deploy_final') {
      const status = await remote(target, { operation: 'deploy-status', moveId: move.id }, signal);
      observed = status.deployed.includes(step.step === 'deploy_test' ? 'test' : 'live') ? 'done' : 'absent';
    } else if (step.step === 'finalize') observed = loadMove(move.id).state === 'completed' ? 'done' : 'absent';
    else if (step.step === 'switch_dns') observed = (await cloudflare.pointsAt(context.plan.domains[0], context.plan.recordValue)).ok ? 'done' : 'absent';
    else if (step.step === 'certificate') observed = 'absent';
  } catch { observed = 'unknown'; }
  if (context.abandoned) return;
  if (observed !== 'unknown') step = { ...step, resources: { ...step.resources, uncheckedSince: null } };
  const decision = recoverStep(move, step, observed);
  if (decision.action === 'rerun' || decision.action === 'mark_done') return runStep(context, step);
  if (decision.action === 'undo_then_rerun') {
    try {
      if (definition.undo === 'move-undo') await remote(target, onCopy(move, 'deploy-teardown'), signal);
      if (definition.undo === 'revert-dns') { await cloudflare.revertRecord(step.resources.records ?? []); saveMove({ ...loadMove(move.id), switched_at: null, updated_at: now() }); }
    } catch (error) { if (!context.abandoned) giveUp(move, step, `${LABELS[step.step]} was interrupted and DockNest could not clean it up. ${plain(error)}`); return; }
    if (context.abandoned) return;
    saveStep({ ...step, state: 'pending', finished_at: null, resources: { ...step.resources, ...(step.step === 'deploy_final' ? { started: false } : {}) } });
    return;
  }
  if (decision.action === 'recovery_required') transition(loadMove(move.id), 'recovery_required', { error: decision.reason });
  if (decision.action === 'retry_later') {
    const uncheckedSince = step.resources.uncheckedSince ?? now();
    if (!step.resources.uncheckedSince) saveStep({ ...step, resources: { ...step.resources, uncheckedSince } });
    const cancelled = loadMove(move.id).cancel_requested;
    if (!cancelled && Date.now() - Date.parse(uncheckedSince) < QUEUE_LIMITS.stopped * 1000 * moveLimits.scale) return;
    giveUp(move, step, `${LABELS[step.step]} was interrupted and DockNest could not check it${cancelled ? '' : ` for ${QUEUE_LIMITS.stopped / 60} minutes`}.`);
  }
}
function giveUp(move, step, error) {
  transaction(() => { saveStep(failStep(step, { result: { error } }, now())); saveMove({ ...loadMove(move.id), error, updated_at: now() }); });
}

const mappedPort = (plan, port) => plan.portMap.find(entry => entry.from === port)?.to ?? port;
export const targetMaintenanceDirectory = site => `/var/lib/docknest/maintenance/${site.id}`;
const siteHtml = async siteId => (await maintenancePage(siteId).catch(() => readFile(new URL('../../remote/maintenance.html', import.meta.url)))).toString('base64');
async function deploy(context, mode, backupId) {
  const { move, job, site, target, plan, signal } = context, { step } = context.current;
  const started = value => { if (mode !== 'live') return; const step = stepOf(loadSteps(move), 'deploy_final'); saveStep({ ...step, resources: { ...step.resources, started: value } }); };
  if (context.current.attempt === 1) started(false);
  const final = stepOf(loadSteps(move), 'final_sync');
  if (mode === 'live' && (final.state !== 'done' || final.resources.resumeAttempted)) throw httpError(409, `${site.name} was started again after this final copy, so DockNest does not start the copy.`);
  const request = { operation: 'deploy-restore', moveId: move.id, job: job.id, mode, portMap: plan.portMap, networks: plan.networks, volumes: plan.volumes ?? [], handPlaced: plan.handPlaced ?? [], ...(plan.compose ? { compose: plan.compose } : {}),
    ...(move.options.envRewrite.length && plan.recordValue ? { envRewrite: { keys: move.options.envRewrite, from: plan.oldAddresses, to: plan.recordValue } } : {}),
    ...(mode === 'live' && plan.domains.length ? { nginx: { siteId: site.id, domains: plan.domains, upstreamPort: plan.web ? mappedPort(plan, plan.web) : null, maintenanceDirectory: plan.maintenanceDirectory ?? targetMaintenanceDirectory(site), stagingRoot: site.config.stagingRoot || '/var/lib/docknest', maintenanceHtml: await siteHtml(site.id), path: plan.healthPath } } : {}) };
  if (mode === 'live' && plan.kind !== 'static' && plan.domains.length && !plan.web) throw httpError(409, 'DockNest could not find which port serves the website, so it cannot route the domain on the new server.');
  const status = await remote(target, { operation: 'deploy-status', moveId: move.id }, signal);
  if (status.deployed.includes(mode)) return status.finalized ? { mode, ...stepOf(loadSteps(move), step).resources } : remote(target, request, signal);
  if (mode === 'live' && status.present) await remote(target, onCopy(move, 'deploy-teardown'), signal);
  started(false);
  const { plaintextChecksum, chain } = await moveTransport.upload(target, backupId, job.id);
  if (context.abandoned) return;
  started(true);
  return remote(target, { ...request, plaintextChecksum, ...(chain ? { chain } : {}) }, signal);
}
const deployOutcome = result => ({ resources: { mode: result.mode, containers: result.containers, running: result.running ?? [], paths: result.paths ?? [], nginx: result.nginx ?? null, ...(result.temporaryFolders?.length ? { temporaryFolders: result.temporaryFolders } : {}) }, result: { ports: result.ports, mailBlocked: result.mailBlocked, method: result.method ?? null, status: 'deployed' } });

async function copyMissing(move, target, signal) {
  const { deployed, missing = [] } = await remote(target, { operation: 'deploy-status', moveId: move.id, checkContainers: true }, signal);
  const gone = !deployed.includes('live') || missing.length > 0;
  transaction(() => { const current = loadMove(move.id); if (gone || current.preflight.copyMissing || current.preflight.copyUnsure) saveMove({ ...current, preflight: { ...current.preflight, copyMissing: gone, copyUnsure: false } }); });
  return gone;
}
async function requireCopy(move, site, target, signal) {
  if (await copyMissing(move, target, signal)) throw httpError(409, `The copy of ${site.name} is not on ${target.name} any more.`);
}
function settleFolders(siteId, placed) {
  const config = JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(siteId).config), { mountExclusions, changes } = folderPlaces(config.mountExclusions, placed);
  if (changes.length) db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({ ...config, mountExclusions }), siteId);
  return changes;
}
const STEPS = {
  async preflight({ move, plan }) {
    const preview = await previewFacts(move.site_id, move.target_server_id, move.options, move.id);
    if (!preview.result.canStart) throw httpError(409, preview.result.sentence);
    if (JSON.stringify(preview.plan.portMap) !== JSON.stringify(plan.portMap)) throw httpError(409, 'A port on the new server was taken since you reviewed the move. Start the move again.');
    return { result: { status: preview.result.verdict } };
  },
  deploy_test: async context => deployOutcome(await deploy(context, 'test', loadMove(context.move.id).backup_id)),
  async test({ move, target, plan, signal }) {
    if (plan.kind === 'static') return { result: { status: 'passed', static: true } };
    const deployed = loadSteps(move).find(step => step.step === 'deploy_test');
    const http = plan.domains.length && plan.web ? { port: mappedPort(plan, plan.web), host: plan.domains[0], path: plan.healthPath } : null;
    const result = await remote(target, { operation: 'move-test', moveId: move.id, running: deployed.resources.running ?? [], http }, signal);
    return { result: { status: 'passed', http: result.http } };
  },
  deploy_final: async context => deployOutcome(await deploy(context, 'live', loadMove(context.move.id).final_backup_id)),
  async certificate({ move, target, signal }) {
    const result = await remote(target, { operation: 'move-certificate', moveId: move.id }, signal);
    return { result: { status: result.status, ...(result.reason ? { reason: result.reason } : {}), ...(result.command ? { command: result.command } : {}) } };
  },
  async switch_dns({ move, site, target, plan, current, signal }) {
    await requireCopy(move, site, target, signal);
    const existing = loadSteps(move).find(step => step.step === 'switch_dns')?.resources.records ?? null;
    const journal = await cloudflare.switchRecord(plan.domains[0], { ipv4: plan.recordValue, ipv6: plan.recordValue6 }, { existing, onJournal: records => transaction(() => {
      saveStep({ ...current, resources: { ...current.resources, records } });
      db.prepare('UPDATE site_moves SET switched_at=COALESCE(switched_at,?),updated_at=? WHERE id=?').run(now(), now(), move.id);
    }) });
    db.prepare('UPDATE site_moves SET switched_at=?,updated_at=? WHERE id=?').run(now(), now(), move.id);
    return { resources: { records: journal }, result: { status: 'switched' } };
  },
  async finalize({ move, site, source, target, plan, signal }) {
    await requireCopy(move, site, target, signal);
    await remote(target, { operation: 'move-finalize-target', moveId: move.id }, signal);
    const latest = loadMove(move.id);
    const retired = latest.preflight.skipRetire ? { containers: [], skipped: true } : await remote(source, { operation: 'move-retire-source', moveId: move.id, config: site.config, ...movedData(latest) }, signal);
    transaction(() => {
      const current = loadMove(move.id);
      if (current.state === 'completed') return;
      db.prepare('UPDATE sites SET server_id=? WHERE id=?').run(target.id, site.id);
      forgetState(site.id);
      const row = db.prepare('SELECT config FROM sites WHERE id=?').get(site.id), config = JSON.parse(row.config), previousDirectory = config.maintenance?.directory ?? null;
      if (plan.maintenanceDirectory && plan.maintenanceDirectory !== site.config.maintenance.directory) db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({ ...config, maintenance: { ...config.maintenance, directory: plan.maintenanceDirectory } }), site.id);
      const folders = settleFolders(site.id, stepOf(loadSteps(current), 'deploy_final')?.resources.temporaryFolders);
      const step = loadSteps(current).find(item => item.step === 'finalize');
      saveStep(completeStep(step.state === 'running' ? step : beginStep(step, now()), { resources: { retired: retired.containers.map(({ name, restartPolicy }) => ({ name, restartPolicy })), previousMaintenanceDirectory: previousDirectory, oldServerSkipped: !!retired.skipped, ...(folders.length ? { folders } : {}) }, result: { status: 'done' } }, now()));
      const retainUntil = new Date(Date.now() + RETENTION_DAYS * 86400000).toISOString();
      saveMove(applyTransition(current, 'completed', now(), { retain_until: retainUntil, error: null }));
      audit('worker', 'move.complete', site.id, { move: move.id, from: source.id, to: target.id });
    });
    if (incrementalSettings(site.id).enabled) await discardIncrementalState(site.id, { server: source });
    await confirmKnownGood(site.id, { source: 'restore', actor: 'move:' + move.id, rekey: true, remote }).catch(() => {});
  },
};

const OWNER_STEPS = {
  async sb_stop_new({ move, source, target, signal }) {
    if ((await oldServerStatus(move, signal)) !== 'idle') throw httpError(409, `DockNest cannot reach ${source.name}, or it still runs a step of this move, so the copy on ${target.name} keeps running.`);
    const result = await remote(target, onCopy(move, 'move-stop-target'), signal);
    if (move.preflight.copyMissing) await copyMissing(move, target, signal);
    return { resources: { stopped: result.containers.map(({ name, restartPolicy }) => ({ name, restartPolicy })) }, result: { status: 'stopped' } };
  },
  async sb_start_old({ move, site, source, target, plan, signal }, step) {
    if (stepOf(loadSteps(move), 'sb_stop_new').state === 'skipped') {
      if (!step.resources.startAnyway) throw httpError(409, `The copy on ${target.name} may still run, so DockNest did not start ${site.name} on ${source.name} by itself.`);
      delete step.resources.startAnyway; saveStep(step);
    }
    const finalized = loadSteps(move).find(step => step.step === 'finalize')?.state === 'done' && !move.preflight.oldCopyRunning;
    const config = { ...site.config, maintenance: { ...site.config.maintenance, directory: loadSteps(move).find(step => step.step === 'finalize')?.resources.previousMaintenanceDirectory ?? site.config.maintenance.directory } };
    await remote(source, { operation: finalized ? 'move-unretire-source' : 'move-resume-source', moveId: move.id, config, running: plan.running ?? [] }, signal);
    return { result: { status: 'started' } };
  },
  async sb_dns({ move, plan }) {
    if (!plan.domains.length) return { result: { skipped: 'The site has no domain.' } };
    if (move.options.dnsMode === 'cloudflare') { await cloudflare.revertRecord(loadSteps(move).find(step => step.step === 'switch_dns')?.resources.records ?? []); return { result: { status: 'reverted' } }; }
    return { result: { record: { type: 'A', name: plan.domains[0], value: plan.sourceValue } } };
  },
  async sb_finalize({ move, site, source, target }, step) {
    transaction(() => {
      const current = loadMove(move.id);
      if (current.state !== 'switching_back') return;
      db.prepare('UPDATE sites SET server_id=? WHERE id=?').run(source.id, site.id);
      forgetState(site.id);
      const finalizeStep = loadSteps(current).find(item => item.step === 'finalize');
      if (finalizeStep?.state === 'done' && 'previousMaintenanceDirectory' in finalizeStep.resources) {
        const config = JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(site.id).config), previous = finalizeStep.resources.previousMaintenanceDirectory;
        const maintenance = { ...config.maintenance }; if (previous) maintenance.directory = previous; else delete maintenance.directory;
        db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({ ...config, maintenance }), site.id);
      }
      settleFolders(site.id, finalizeStep?.state === 'done' ? (finalizeStep.resources.folders ?? []).map(({ from, to }) => ({ source: to.source, was: to.filesystem, placed: from.source, filesystem: from.filesystem })) : []);
      saveStep(completeStep(step, { result: { status: 'done' } }, now()));
      saveMove(applyTransition(current, 'switched_back', now(), { error: null, preflight: { ...current.preflight, copyLeft: stepOf(loadSteps(current), 'sb_stop_new').state === 'skipped' } }));
      audit('worker', 'move.switch_back', site.id, { move: move.id, from: target.id, to: source.id });
    });
    return { final: true };
  },
  async sb_keep_new({ move, site, source, target, signal }, step) {
    const needsName = stepOf(loadSteps(move), 'sb_start_old').attempt > 0;
    const mayRunAgain = `${site.name} may run on ${source.name} again, so DockNest did not start the copy on ${target.name} by itself.`;
    if (needsName && !step.resources.startAnyway) throw httpError(409, mayRunAgain);
    await requireCopy(move, site, target, signal);
    if (needsName) {
      delete step.resources.startAnyway; saveStep(step);
      if (!isLost(await oldServerStatus(move, signal))) throw httpError(409, mayRunAgain);
    }
    await remote(target, onCopy(move, 'move-start-target'), signal);
    transaction(() => {
      const current = loadMove(move.id), steps = loadSteps(current), finished = stepOf(steps, 'finalize').state === 'done';
      const oldCopyRunning = finished ? !!current.preflight.oldCopyRunning || stepOf(steps, 'sb_start_old').attempt > 0 : !!current.preflight.skipRetire;
      removeBackSteps(move.id);
      for (const step of steps) if (planned(move, step) && step.state === 'failed') saveStep({ ...step, state: 'pending', finished_at: null });
      saveMove(applyTransition(current, finished ? 'completed' : 'running', now(), { error: null, preflight: { ...current.preflight, oldCopyRunning } }));
      audit('worker', 'move.keep_new', move.site_id, { move: move.id });
    });
    return { final: true };
  },
  async retire_old({ move, site, source, signal }) {
    const retired = await remote(source, { operation: 'move-retire-source', moveId: move.id, config: site.config, ...movedData(move) }, signal);
    transaction(() => { const current = loadMove(move.id); saveMove({ ...current, preflight: { ...current.preflight, oldCopyRunning: false, oldLost: false }, error: null, updated_at: now() }); });
    return { resources: { retired: retired.containers.map(({ name, restartPolicy }) => ({ name, restartPolicy })) }, result: { status: 'disabled' } };
  },
  async remove_old({ move, site, source, signal }, step) {
    const keepPaths = [];
    const collect = value => { if (typeof value === 'string' && value.startsWith('/')) keepPaths.push(value); else if (value && typeof value === 'object') Object.values(value).forEach(collect); };
    for (const row of db.prepare('SELECT config FROM sites WHERE id<>?').all(site.id)) { try { collect(JSON.parse(row.config)); } catch {  } }
    const result = await remote(source, { operation: 'move-remove-old', moveId: move.id, config: site.config, deleteData: !!step.resources.deleteData, ...movedData(move), keepPaths: [...new Set(keepPaths)].slice(0, 2000) }, signal);
    const { dataKept, volumes = [], paths = [], kept = [], keptVolumes = [], partlyDeleted = [], stopped = false, dataUnknown = false, leftOutUnknown = false } = result;
    transaction(() => {
      const current = loadMove(move.id);
      saveStep(completeStep(step, { result: { status: 'removed', dataKept, volumes, paths, kept, keptVolumes, partlyDeleted, stopped, dataUnknown, leftOutUnknown } }, now()));
      saveMove(applyTransition({ ...current, preflight: { ...current.preflight, removed: { dataKept } } }, 'cleaned', now(), { error: null }));
      audit('worker', 'move.cleanup', site.id, { move: move.id, dataDeleted: [volumes, paths, partlyDeleted].some(list => list.length) });
    });
    return { final: true };
  },
};
const planned = (move, step) => planSteps(move.options).some(item => item.name === step.step);
const removeBackSteps = moveId => db.prepare(`DELETE FROM site_move_steps WHERE move_id=? AND step IN (${[...SWITCH_BACK_STEPS, KEEP_STEP].map(() => '?').join(',')})`).run(moveId, ...SWITCH_BACK_STEPS, KEEP_STEP);
function addOwnerSteps(moveId, names, resources = {}) {
  const insert = db.prepare("INSERT INTO site_move_steps(move_id,step,attempt,state,resources,result) VALUES(?,?,0,'pending',?,'{}') ON CONFLICT(move_id,step) DO UPDATE SET state='pending',started_at=NULL,finished_at=NULL,resources=excluded.resources,result='{}'");
  for (const name of names) insert.run(moveId, name, JSON.stringify(resources));
}
export async function switchBack(moveId, actor, { confirmation } = {}) {
  const pending = loadMove(moveId);
  let unconfirmed = false;
  if (pending && canSwitchBack(pending, loadSteps(pending))) {
    const source = server(pending.source_server_id).name, target = server(pending.target_server_id).name, site = db.prepare('SELECT name FROM sites WHERE id=?').get(pending.site_id)?.name;
    if ((await oldServerStatus(pending)) !== 'idle') throw httpError(409, `DockNest cannot reach ${source}, or it still runs a step of this move, so nothing was changed. Press Switch back when it answers.`);
    const status = await serverStatus(pending, pending.target_server_id);
    if (status === 'busy') throw httpError(409, `${target} still runs a step of this move, so nothing was changed. Press Switch back again in a minute.`);
    unconfirmed = status !== 'idle';
    if (unconfirmed && confirmation !== site) throw httpError(409, `DockNest cannot reach ${target} to stop the copy there, so it may still run and may send mail or run scheduled jobs next to ${site} on ${source}. Type the app name to switch back anyway.`, { code: 'SWITCH_BACK_NEEDS_NAME' });
  }
  return transaction(() => {
    const move = loadMove(moveId);
    if (!move) throw httpError(404, 'Move not found.');
    if (!canSwitchBack(move, loadSteps(move))) throw httpError(409, 'Switch back is possible after the switch, while the old copy is kept.');
    if (moveJob(moveId)) throw httpError(409, 'DockNest is still working on this move. Wait a minute and press it again.');
    if (move.state === 'completed' && (blocksChanges(move.site_id) || maintenanceActive(move.site_id))) throw httpError(409, 'Turn maintenance off first.');
    db.prepare('DELETE FROM site_move_steps WHERE move_id=? AND step=?').run(moveId, KEEP_STEP);
    addOwnerSteps(moveId, SWITCH_BACK_STEPS);
    if (unconfirmed) {
      const steps = loadSteps(move);
      saveStep(skipStep(stepOf(steps, 'sb_stop_new'), 'The new server could not be reached.', now()));
      saveStep({ ...stepOf(steps, 'sb_start_old'), resources: { startAnyway: true } });
    }
    transition(move, 'switching_back', { error: null });
    audit(actor, 'move.switch_back.start', move.site_id, { move: moveId, ...(unconfirmed ? { copyStopUnconfirmed: true } : {}) });
    return moveView(moveId);
  });
}
export async function forgetOldCopy(moveId, { confirmation }, actor) {
  const pending = loadMove(moveId), refusal = 'This is possible only after a finished move whose old server cannot be reached.';
  if (!pending) throw httpError(404, 'Move not found.');
  if (!canForgetOldCopy(pending, loadSteps(pending))) throw httpError(409, refusal);
  if (confirmation !== db.prepare('SELECT name FROM sites WHERE id=?').get(pending.site_id)?.name) throw httpError(409, 'Type the app name to confirm forgetting the old copy.');
  await refuseWhileOldServerAnswers(pending, 'DockNest can stop and remove the old copy there');
  return transaction(() => {
    const move = loadMove(moveId), steps = loadSteps(move);
    if (!canForgetOldCopy(move, steps)) throw httpError(409, refusal);
    transition({ ...move, preflight: { ...move.preflight, forgotten: true } }, 'cleaned', { error: null });
    audit(actor, 'move.forget_old', move.site_id, { move: moveId, copyLeft: copyOnTarget(move, steps) });
    return moveView(moveId);
  });
}
export function disableOldCopy(moveId, actor) {
  return transaction(() => {
    const move = loadMove(moveId);
    if (!move) throw httpError(404, 'Move not found.');
    if (!isFinished(move) || !move.preflight.oldCopyRunning) throw httpError(409, 'The old copy of this move is already stopped.');
    if (moveJob(moveId)) return moveView(moveId);
    addOwnerSteps(moveId, [RETIRE_STEP]);
    audit(actor, 'move.disable_old.start', move.site_id, { move: moveId });
    return moveView(moveId);
  });
}
export function removeOldCopy(moveId, { confirmation, deleteData = false }, actor) {
  return transaction(() => {
    const move = loadMove(moveId);
    if (!move) throw httpError(404, 'Move not found.');
    if (!isFinished(move)) throw httpError(409, 'There is no stopped old copy to remove for this move.');
    if (move.preflight.oldCopyRunning) throw httpError(409, 'The old copy may still run. Press Disable old copy first.');
    const site = db.prepare('SELECT name FROM sites WHERE id=?').get(move.site_id);
    if (confirmation !== site?.name) throw httpError(409, 'Type the app name to confirm removing the old copy.');
    if (removing(loadSteps(move))) throw httpError(409, 'The old copy is already being removed.');
    addOwnerSteps(moveId, [REMOVE_STEP], { deleteData: !!deleteData });
    saveMove({ ...move, error: null, updated_at: now() });
    audit(actor, 'move.cleanup.start', move.site_id, { move: moveId, deleteData: !!deleteData });
    return moveView(moveId);
  });
}
const continuesUndo = (move, steps) => !wentLive(move, steps) && (!!move.preflight.undoing || steps.some(step => step.state === 'undo_failed') || !!stepOf(steps, 'deploy_final').resources.stopping);
const STEP_SERVERS = { preflight: 'both', finalize: 'both', sb_stop_new: 'both', backup: 'old', final_sync: 'old', sb_start_old: 'old', deploy_test: 'new', test: 'new', deploy_final: 'new', certificate: 'new', sb_keep_new: 'new' };
const isStuck = step => ['running', 'failed', 'undo_failed'].includes(step.state);
function serversToResolve(move, steps, action) {
  const undo = rollbackPlan(move, steps)[0]?.undo;
  const needs = action === 'undo' || continuesUndo(move, steps) ? { 'resume-source': 'old', 'move-undo': 'new' }[undo]
    : backStarted(steps) && stepOf(steps, 'sb_stop_new').state === 'skipped' && !oldStarted(steps) && !stepOf(steps, KEEP_STEP) ? 'both'
    : STEP_SERVERS[steps.findLast(step => isStuck(step) && !(backStarted(steps) && planned(move, step)))?.step];
  return { old: [move.source_server_id], new: [move.target_server_id], both: [move.source_server_id, move.target_server_id] }[needs] ?? [];
}
async function finishWithoutNewServer(moveId, action, actor, confirmation) {
  const pending = loadMove(moveId), refusal = 'This is possible only while the app runs on the old server and the new server cannot be reached to remove the copy.';
  if (!pending) throw httpError(404, 'Move not found.');
  if (!removalWaits(pending, loadSteps(pending))) throw httpError(409, refusal);
  if (confirmation !== db.prepare('SELECT name FROM sites WHERE id=?').get(pending.site_id)?.name) throw httpError(409, 'Type the app name to confirm finishing without the new server.');
  const status = await serverStatus(pending, pending.target_server_id), target = server(pending.target_server_id).name;
  if (status === 'refused') throw httpError(409, `${target} answers, but DockNest cannot use it. Open Servers and test the connection; DockNest then removes the copy by itself.`);
  if (!isLost(status)) throw httpError(409, `${target} answers again. DockNest removes the copy there by itself within a few minutes.`);
  return transaction(() => {
    const move = loadMove(moveId), steps = loadSteps(move);
    if (moveJob(moveId)) throw httpError(409, 'DockNest is still working on this move. Wait a minute and press it again.');
    if (!removalWaits(move, steps)) throw httpError(409, refusal);
    for (const { step } of rollbackPlan(move, steps)) saveStep(undoFailedStep(stepOf(steps, step), { undoError: 'The new server could not be reached.' }, now()));
    transition({ ...move, preflight: { ...move.preflight, copyLeft: true } }, move.cancel_requested ? 'cancelled' : 'rolled_back');
    audit(actor, 'move.resolve', move.site_id, { move: moveId, action, copyLeft: copyOnTarget(move, steps) });
    return moveView(moveId);
  });
}
async function finishWithoutOldServer(moveId, action, actor, confirmation) {
  const pending = loadMove(moveId), refusal = 'This is possible only while the move needs the old server and that server cannot be reached.';
  if (!pending) throw httpError(404, 'Move not found.');
  const mode = withoutOldServer(pending, loadSteps(pending));
  if (!mode) throw httpError(409, refusal);
  if (confirmation !== db.prepare('SELECT name FROM sites WHERE id=?').get(pending.site_id)?.name) throw httpError(409, 'Type the app name to confirm finishing without the old server.');
  await refuseWhileOldServerAnswers(pending, 'DockNest can go on with it');
  if (mode !== 'leave-stopped' && !(await serversIdle(pending, [pending.target_server_id]))) throw httpError(409, `DockNest cannot reach ${server(pending.target_server_id).name}, or a step of this move is still running there.`);
  return transaction(() => {
    const move = loadMove(moveId), steps = loadSteps(move);
    if (withoutOldServer(move, steps) !== mode) throw httpError(409, refusal);
    if (moveJob(moveId)?.status === 'move_running') throw httpError(409, 'DockNest is still working on this move. Wait a minute and press it again.');
    db.prepare("UPDATE jobs SET status='failed',stage='cancelled',finished_at=? WHERE type='site-move' AND status='move_queued' AND json_extract(details,'$.moveId')=?").run(now(), moveId);
    if (mode === 'finish') {
      saveStep({ ...stepOf(steps, 'finalize'), state: 'pending', finished_at: null });
      saveMove(applyTransition({ ...move, preflight: { ...move.preflight, skipRetire: true, oldCopyRunning: true } }, 'running', now(), { error: null }));
    } else if (mode === 'keep-new') {
      addOwnerSteps(moveId, [KEEP_STEP], { startAnyway: true });
      saveMove(applyTransition(move, 'switching_back', now(), { error: null }));
    } else {
      for (const step of steps) if (isStuck(step)) saveStep({ ...step, state: 'failed' });
      db.prepare("UPDATE jobs SET status='failed',stage='failed',error='The move was finished without the old server, so its recovery cannot be checked.' WHERE id=? AND status='recovery_required'").run(stepOf(steps, 'final_sync').resources.jobId ?? '');
      saveStep(undoneStep(stepOf(steps, 'final_sync'), { undoError: 'The old server could not be reached.' }, now()));
      if (move.preflight.copyMissing) saveStep(undoneStep(stepOf(steps, 'deploy_final'), { undoError: 'The copy was not on the new server.' }, now()));
      removeBackSteps(moveId);
      const ended = { ...move, switched_at: move.preflight.copyMissing ? null : move.switched_at, preflight: { ...move.preflight, appStopped: true }, error: null, updated_at: now() };
      saveMove(move.state === 'rolling_back' ? ended : applyTransition(ended, 'rolling_back', now()));
    }
    audit(actor, 'move.resolve', move.site_id, { move: moveId, action });
    return moveView(moveId);
  });
}
export async function resolveMove(moveId, action, actor, { confirmation } = {}) {
  if (action === 'finish-without-new-server') return finishWithoutNewServer(moveId, action, actor, confirmation);
  if (action === 'finish-without-old-server') return finishWithoutOldServer(moveId, action, actor, confirmation);
  const pending = loadMove(moveId);
  if (pending?.state === 'recovery_required') {
    const steps = loadSteps(pending), needed = serversToResolve(pending, steps, action);
    const removes = (action === 'undo' || continuesUndo(pending, steps)) && onlyRemovalLeft(pending, steps), statuses = [];
    for (const serverId of needed) statuses.push(serverId === pending.source_server_id ? await oldServerStatus(pending) : await serverStatus(pending, serverId));
    if (!statuses.every(status => status === 'idle' || (removes && (isLost(status) || status === 'refused')))) throw httpError(409, `DockNest cannot reach ${needed.map(serverId => server(serverId).name).join(' or ')}, or a step of this move is still running there. Try again in a minute.`);
  }
  return transaction(() => {
    const move = loadMove(moveId);
    if (!move) throw httpError(404, 'Move not found.');
    if (move.state !== 'recovery_required') throw httpError(409, 'This move does not need a decision.');
    if (db.prepare("SELECT 1 FROM jobs WHERE type='site-move' AND json_extract(details,'$.moveId')=? AND status IN ('move_queued','move_running')").get(moveId)) throw httpError(409, 'DockNest is still working on this move. Try again in a minute.');
    if (copyRemoved(loadSteps(move))) removeBackSteps(moveId);
    const steps = loadSteps(move), switchingBack = backStarted(steps);
    if (action === 'retry' && nameUsedUp(steps)) throw httpError(409, 'The app name allowed one start. Use Switch back, or Finish without the old server and type the name again.');
    const stuck = steps.filter(step => isStuck(step) && !(switchingBack && planned(move, step))), unconfirmed = action === 'undo' && undoNeedsName(move, steps);
    if (action === 'undo') {
      if (wentLive(move, steps) || switchingBack) throw httpError(409, 'The switch has happened, so this move cannot be undone. Use Switch back.');
      if (unconfirmed) {
        if (confirmation !== db.prepare('SELECT name FROM sites WHERE id=?').get(move.site_id)?.name) throw httpError(409, 'The copy on the new server may still be running. Type the app name to confirm Undo.', { code: 'UNDO_NEEDS_NAME' });
        const final = stepOf(steps, 'final_sync');
        final.resources.startAnyway = true; saveStep(final);
      }
      for (const step of stuck) if (step.state === 'running') saveStep({ ...step, state: 'failed', finished_at: now() });
      for (const step of stuck) if (step.state === 'undo_failed') saveStep({ ...step, state: 'failed' });
      saveMove(applyTransition(move, 'rolling_back', now(), { error: null }));
    } else {
      const undoing = !switchingBack && continuesUndo(move, steps), stop = stepOf(steps, 'sb_stop_new');
      if (stop?.state === 'skipped' && !oldStarted(steps)) stuck.push(stop);
      for (const step of stuck) saveStep(undoing ? { ...step, state: 'failed' } : { ...step, state: 'pending', finished_at: null });
      saveMove(applyTransition(move, switchingBack ? 'switching_back' : undoing ? 'rolling_back' : 'running', now(), { error: null }));
    }
    audit(actor, 'move.resolve', move.site_id, { move: moveId, action, ...(unconfirmed ? { copyStopUnconfirmed: true } : {}) });
    return moveView(moveId);
  });
}

export { MoveStateError, describeDuration };
