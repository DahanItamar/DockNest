import { helperSource } from '../helper-bundle.js';
import { db, id, audit, transaction } from '../db.js';
import { deploymentHeld } from '../deployment-hold.js';
import { transport, uploadBackupTo, jobRunners, restoreSources, movingSite } from '../engine.js';
import { runtimeSchema, isRootfulDocker } from '../runtime.js';
import { chainSize, loadChain, verifyChainLinks } from '../incremental.js';
import { targetSummary } from '../site-storage.js';
import { recordTestVerification } from '../recovery-evidence.js';
import { failStranded, notYetFailed, recordDamage } from '../artifact-journal.js';
import { secretValue } from '../moves/state.js';
import { validateLimits, cpuProblem } from './limits.js';
import { heldBy } from './hold.js';
import { noteInventoryChange } from '../runbook/state.js';
import { cleanupHeld } from '../cleanup-hold.js';
import { launchHeld } from '../launches/hold.js';
import { jobServers } from '../lane-holds.js';
import { provenKeys, restoredKeysRequest, compareRestoredKeys, KEY_CHANGED_CHECK } from '../keys-safe/restored.js';
import { markVerified } from '../keys-safe/store.js';
import { saveOwnership } from './ownership.js';

export const STEPS = Object.freeze(['check_space', 'copy_backup', 'restore_copy', 'start_containers', 'check_health', 'clean_up']);
export const LABELS = Object.freeze({ check_space: 'Check space', copy_backup: 'Copy backup', restore_copy: 'Restore copy', start_containers: 'Start containers', check_health: 'Check health', clean_up: 'Clean up' });
export const RESULTS = Object.freeze(['passed', 'failed', 'couldnt_run', 'cancelled']);
const NEXT = { check_space: 'copy_backup', copy_backup: 'restore_copy', restore_copy: 'start_containers', start_containers: 'check_health' };
export const testTiming = { scale: 1, stableSeconds: 60, pollSeconds: 10, cancelPollMs: 1000, cleanupSeconds: 600, retryMinutes: [5, 15, 60], blockedHours: 24, lineHours: 168 };
export const testTransport = {
  remote: (server, request, options) => transport.remote(server, request, () => {}, () => {}, options),
  upload: uploadBackupTo,
  now: () => Date.now(),
};
const reaperSource = helperSource().toString('base64');
const LOCKED = new Set(['restore-test-prepare', 'restore-test-run', 'restore-test-teardown']);
const iso = ms => new Date(ms).toISOString();
const clock = () => testTransport.now();
const httpError = (status, code, message) => Object.assign(new Error(message), { status, code });
const server = serverId => db.prepare('SELECT * FROM servers WHERE id=?').get(serverId);

export function plainReason(text, fallback = 'The test could not finish.') {
  let value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!value || secretValue.test(value)) return fallback;
  value = value.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address]').replace(/(?:\/[\w.@%+-]+){2,}\/?/g, '[path]');
  return value.length > 300 ? value.slice(0, 297) + '...' : value;
}
const CHECK_KINDS = new Set(['package', 'authentic', 'running', 'health', 'stable', 'database', 'sqlite', 'dump', 'http', 'static-files', 'keys', 'runtime-socket', 'ownership']);
const CHECK_STATUS = new Set(['passed', 'failed', 'skipped', 'not-configured', 'noted']);
function cleanChecks(list) {
  const checks = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || !CHECK_KINDS.has(item.kind) || !CHECK_STATUS.has(item.status)) continue;
    checks.push({ name: String(item.name ?? '').slice(0, 60), kind: item.kind, target: item.target == null ? null : String(item.target).slice(0, 80), status: item.status, detail: item.detail == null ? null : plainReason(item.detail, null)?.slice(0, 120) ?? null });
  }
  while (JSON.stringify(checks).length > 8000) checks.splice(Math.max(0, checks.length - 2), 1);
  return checks;
}

export function loadTest(testId) {
  const row = db.prepare('SELECT * FROM restore_tests WHERE id=?').get(testId);
  return row ? { ...row, limits: JSON.parse(row.limits), progress: JSON.parse(row.progress), checks: JSON.parse(row.checks), cancel_requested: !!row.cancel_requested } : null;
}
export const loadSteps = testId => db.prepare('SELECT * FROM restore_test_steps WHERE test_id=?').all(testId).sort((a, b) => STEPS.indexOf(a.step) - STEPS.indexOf(b.step));
const saveProgress = (test, changes) => { test.progress = { ...test.progress, ...changes }; db.prepare('UPDATE restore_tests SET progress=? WHERE id=?').run(JSON.stringify(test.progress), test.id); };
function setStep(testId, step, state, detail) {
  const at = iso(clock()), text = detail == null ? null : plainReason(detail, null);
  if (state === 'running') db.prepare('UPDATE restore_test_steps SET state=?,detail=COALESCE(?,detail),started_at=COALESCE(started_at,?),finished_at=NULL WHERE test_id=? AND step=?').run(state, text, at, testId, step);
  else if (state === 'skipped') db.prepare('UPDATE restore_test_steps SET state=?,detail=COALESCE(?,detail),finished_at=? WHERE test_id=? AND step=?').run(state, text, at, testId, step);
  else db.prepare('UPDATE restore_test_steps SET state=?,detail=COALESCE(?,detail),started_at=COALESCE(started_at,?),finished_at=? WHERE test_id=? AND step=?').run(state, text, at, at, testId, step);
}
const stepSeconds = (testId, names) => names.reduce((sum, name) => {
  const row = db.prepare('SELECT started_at,finished_at,state FROM restore_test_steps WHERE test_id=? AND step=?').get(testId, name);
  return sum + (row?.state === 'done' && row.started_at && row.finished_at ? Math.max(0, (Date.parse(row.finished_at) - Date.parse(row.started_at)) / 1000) : 0);
}, 0);

export function latestTestableBackup(siteId, sourceTargetId = null) {
  if (sourceTargetId) return db.prepare("SELECT b.* FROM backups b JOIN backup_copies c ON c.backup_id=b.id AND c.target_id=? AND c.status='verified' AND c.delete_state IS NULL WHERE b.site_id=? AND NOT EXISTS (SELECT 1 FROM retention_operations r WHERE r.backup_id=b.id) ORDER BY b.captured_at DESC,b.id DESC LIMIT 1").get(sourceTargetId, siteId) ?? null;
  return db.prepare('SELECT * FROM backups b WHERE b.site_id=? AND b.verified=1 AND NOT EXISTS (SELECT 1 FROM retention_operations r WHERE r.backup_id=b.id) ORDER BY b.captured_at DESC,b.id DESC LIMIT 1').get(siteId) ?? null;
}
export function testableBackup(siteId, backupId = null, sourceTargetId = null) {
  if (sourceTargetId && !targetSummary(sourceTargetId)) throw httpError(409, 'SOURCE_UNAVAILABLE', 'The copy storage chosen for restore tests was removed. Choose another one.');
  const backup = backupId ? db.prepare(`SELECT * FROM backups WHERE id=? AND site_id=?${sourceTargetId ? '' : ' AND verified=1'}`).get(backupId, siteId) : latestTestableBackup(siteId, sourceTargetId);
  if (!backup && sourceTargetId && !backupId) throw httpError(409, 'NO_VERIFIED_COPY', `Not tested: no verified copy on ${targetSummary(sourceTargetId).name} yet.`);
  if (!backup || db.prepare('SELECT 1 FROM retention_operations WHERE backup_id=?').get(backup.id)) throw httpError(409, 'NO_VERIFIED_BACKUP', 'Not tested: no verified backup yet.');
  return backup;
}

const NO_FALLBACK = 'It never falls back to the main storage.';
const storageName = targetId => targetSummary(targetId)?.name ?? 'the chosen storage';
const verifiedOn = (backup, targetId) => restoreSources(backup).some(source => source.targetId === targetId && source.status === 'verified' && source.path
  && (source.role === 'main' || !!db.prepare('SELECT 1 FROM backup_copies WHERE backup_id=? AND target_id=? AND delete_state IS NULL').get(backup.id, targetId)));
export function copyChainProblem(backupId, targetId) {
  if (!targetSummary(targetId)) return 'The copy storage chosen for this test was removed, so the test did not run. Choose another one in the restore test settings.';
  let members;
  try { members = verifyChainLinks(loadChain(backupId)); } catch { return null; }
  const name = storageName(targetId);
  for (const member of members) {
    if (verifiedOn(member, targetId)) continue;
    return member.id === backupId ? `This backup has no verified copy on ${name}, so the test did not run. ${NO_FALLBACK}` : `Backup ${member.id}, which this backup builds on, has no verified copy on ${name}, so the test did not run. ${NO_FALLBACK}`;
  }
  return null;
}
const copyUnavailableReason = (error, targetId) => error.own
  ? `The copy on ${storageName(targetId)} could not be read or did not pass authentication, so the test did not run. ${NO_FALLBACK}`
  : `Backup ${error.backupId}, which this backup builds on, could not be read from ${storageName(targetId)} or did not pass authentication, so the test did not run. ${NO_FALLBACK}`;
const unreadReason = error => `DockNest could not read ${error.own ? 'this backup' : `backup ${error.backupId}, which this backup builds on,`} from its storage, so the test did not run. Check the storage destinations on the Storage page, then run the test again.`;
const recordTestDamage = (test, backupId, damaged, failed) => transaction(() => {
  const backup = db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);
  if (!backup) return;
  const context = { runId: failed ? null : 'restore-test-' + test.id, origin: 'an automatic restore test', jobId: test.job_id };
  for (const { targetId, role } of damaged) if (role === 'copy' || notYetFailed(backupId)) recordDamage(backup, { targetId, role, method: 'full package authentication failed during an automatic restore test', ...context });
  failStranded(backupId, context);
  if (damaged.length) audit('worker', 'backup.integrity_failed', backupId, { test: test.id });
});
const sourceRecord = source => source ? { role: source.role === 'copy' ? 'copy' : 'main', targetId: source.targetId ? String(source.targetId).slice(0, 64) : null, name: String(source.name ?? '').slice(0, 80) } : null;
export const needsExternalStorage = manifest => (manifest?.excludedPaths || manifest?.backupPlan?.coverage?.excludedPaths || []).some(item => item?.requiredForRestore);
export function createRestoreTest({ siteId, serverId, backupId = null, trigger = 'manual', limits = {}, internet = false, liveServer = false, probe = null, sourceTargetId = null, actor }) {
  if (!['schedule', 'manual'].includes(trigger)) throw httpError(400, 'INVALID', 'Unknown trigger.');
  const checked = validateLimits(limits);
  const site = db.prepare('SELECT * FROM sites WHERE id=?').get(siteId);
  if (!site) throw httpError(404, 'NOT_FOUND', 'App not found.');
  if (db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(siteId)) throw httpError(409, 'SITE_ARCHIVED', 'This app was removed from active apps.');
  const target = server(serverId);
  if (!target) throw httpError(409, 'NO_TEST_SERVER', 'Choose a test server first.');
  if (target.id === site.server_id && !liveServer) throw httpError(409, 'LIVE_SERVER_NOT_ALLOWED', 'Testing on the live server needs the live-server opt-in.');
  const backup = testableBackup(siteId, backupId, sourceTargetId);
  const manifest = JSON.parse(backup.manifest || '{}');
  if (needsExternalStorage(manifest)) throw httpError(409, 'EXTERNAL_STORAGE', 'This app needs external storage that a restore test cannot attach.');
  if (probe !== null && manifest.kind === 'static') throw httpError(409, 'PROBE_STATIC', 'A static site has no container for a web check.');
  const testId = id(), at = iso(clock());
  const record = { ...checked, internet: internet === true, liveServer: target.id === site.server_id, ...(probe ? { probe } : {}), ...(sourceTargetId ? { sourceTargetId } : {}) };
  try {
    transaction(() => {
      db.prepare("INSERT INTO restore_tests(id,site_id,backup_id,backup_captured_at,server_id,trigger,limits,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(testId, siteId, backup.id, backup.captured_at, target.id, trigger, JSON.stringify(record), actor, at);
      for (const step of STEPS) db.prepare("INSERT INTO restore_test_steps(test_id,step,state) VALUES(?,?,'pending')").run(testId, step);
      audit(actor, 'restore_test.enqueue', siteId, { test: testId, trigger, backup: backup.id, server: target.id, ...(sourceTargetId ? { sourceTargetId } : {}) });
    });
  } catch (error) {
    if (/UNIQUE constraint failed: restore_tests\.site_id/.test(error.message)) throw httpError(409, 'TEST_ACTIVE', 'This app already has a restore test that has not finished.');
    throw error;
  }
  return { id: testId };
}
export function cancelRestoreTest(testId, actor) {
  const changed = db.prepare('UPDATE restore_tests SET cancel_requested=1 WHERE id=? AND result IS NULL AND cancel_requested=0').run(testId).changes;
  if (changed) audit(actor, 'restore_test.cancel_requested', testId, {});
  return { cancelRequested: !!changed || !!loadTest(testId)?.cancel_requested };
}

function evidenceFor(test, result, failedStep, checks) {
  const base = { testId: test.id, internet: !!test.limits.internet, checks: checks.length, sourceRole: test.progress?.source?.role === 'copy' || (!test.progress?.source && test.limits.sourceTargetId) ? 'copy' : 'main', ...(test.limits.sourceTargetId ? { sourceTargetId: test.limits.sourceTargetId } : {}) };
  const evidence = [];
  const authentic = checks.find(item => item.kind === 'authentic');
  if (authentic?.status === 'passed') evidence.push(['integrity', { ...base, status: 'passed' }]);
  const socketless = checks.some(item => item.kind === 'runtime-socket');
  if (result === 'passed') evidence.push(['isolatedRestore', { ...base, status: 'passed', ...(socketless ? { notAttached: 'Docker socket not attached in the isolated copy' } : {}) }]);
  else if (failedStep !== 'copy_backup') evidence.push(['isolatedRestore', { ...base, status: 'failed', failedStep }]);
  const data = checks.filter(item => ['database', 'sqlite'].includes(item.kind));
  if (data.length) evidence.push(['application', { ...base, status: data.every(item => item.status === 'passed') ? (result === 'passed' && !socketless ? 'passed' : 'partial') : 'failed', scope: 'configured database checks; application workflows need separate review' }]);
  return evidence;
}
function conclude(test, result, { step = test.step, reason = null, checks = [] } = {}) {
  const all = cleanChecks([...(test.checks || []), ...(checks || [])]);
  const at = clock(), failedStep = result === 'passed' ? null : step;
  const restoreSeconds = loadSteps(test.id).find(row => row.step === 'start_containers')?.state === 'done' || (result === 'passed' && test.progress.kind === 'static') ? Math.round(stepSeconds(test.id, ['copy_backup', 'restore_copy', 'start_containers'])) : null;
  const text = result === 'passed' ? null : plainReason(reason, result === 'cancelled' ? 'The test was cancelled.' : 'The test could not finish.');
  const concluded = transaction(() => {
    if (!test.started_at) setWaiting(test.id, null);
    const changed = db.prepare("UPDATE restore_tests SET result=?,failed_step=?,reason=?,checks=?,restore_seconds=?,total_seconds=?,finished_at=?,step='clean_up',cleanup=COALESCE(cleanup,'done') WHERE id=? AND result IS NULL")
      .run(result, failedStep, text, JSON.stringify(all), restoreSeconds, test.started_at ? Math.round((at - Date.parse(test.started_at)) / 1000) : 0, iso(at), test.id).changes;
    if (!changed) return false;
    db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE type='restore-test' AND json_extract(details,'$.testId')=? AND status='test_waiting'").run(iso(at), test.id);
    if (failedStep && failedStep !== 'clean_up') setStep(test.id, failedStep, result === 'cancelled' ? 'skipped' : 'failed', text);
    for (const row of loadSteps(test.id)) if (row.step !== 'clean_up' && ['pending', 'running'].includes(row.state)) setStep(test.id, row.step, 'skipped');
    const cleanup = db.prepare('SELECT cleanup FROM restore_tests WHERE id=?').get(test.id).cleanup;
    if (cleanup === 'done') setStep(test.id, 'clean_up', 'skipped', 'Nothing reached the test server.');
    if (['passed', 'failed'].includes(result) && test.backup_id) for (const [kind, evidence] of evidenceFor(test, result, failedStep, all)) recordTestVerification(test.backup_id, kind, evidence, test.job_id);
    if (result === 'passed' && test.progress.keysVerified?.length) markVerified(test.site_id, test.id, test.progress.keysVerified);
    audit('worker', 'restore_test.' + result, test.site_id, { test: test.id, ...(failedStep ? { step: failedStep } : {}), server: test.server_id });
    return true;
  });
  if (concluded) noteInventoryChange().catch(() => {});
  return concluded;
}

const activeJob = testId => db.prepare("SELECT id,status FROM jobs WHERE type='restore-test' AND json_extract(details,'$.testId')=? AND status IN ('test_queued','test_running','test_waiting')").get(testId);
const requeue = job => db.prepare("UPDATE jobs SET status='test_queued' WHERE id=? AND status='test_waiting'").run(job.id);
function ensureJob(test, step) {
  const jobId = id();
  transaction(() => {
    if (activeJob(test.id)) return;
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'restore-test','test_queued',?,?,?)")
      .run(jobId, test.site_id, step, iso(clock()), JSON.stringify({ testId: test.id, step, targetServerId: test.server_id }));
    db.prepare('UPDATE restore_tests SET job_id=? WHERE id=?').run(jobId, test.id);
  });
}
const inReview = siteId => !!db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND status='recovery_required' AND type NOT IN ('site-move','restore-test')").get(siteId);
function backupDueOn(serverId, untilMs) {
  return db.prepare('SELECT p.site_id FROM policies p JOIN sites s ON s.id=p.site_id WHERE p.enabled=1 AND s.server_id=? AND p.next_run IS NOT NULL AND p.next_run<=? AND p.site_id NOT IN (SELECT site_id FROM site_archives)').all(serverId, iso(untilMs)).some(policy => !inReview(policy.site_id));
}
const movingOn = serverId => db.prepare('SELECT id,site_id FROM site_moves WHERE source_server_id=? OR target_server_id=?').all(serverId, serverId).some(move => movingSite(move.site_id)?.id === move.id);
const editingOn = serverId => !!db.prepare('SELECT 1 FROM site_edits WHERE server_id=? AND result IS NULL').get(serverId);
const reviewHolds = test => db.prepare("SELECT * FROM jobs WHERE status='recovery_required' AND (type<>'backup' OR site_id=?)").all(test.site_id).some(job => jobServers(job).includes(test.server_id));
const nextInLine = test => db.prepare('SELECT id FROM restore_tests WHERE server_id=? AND result IS NULL AND started_at IS NULL ORDER BY created_at,id LIMIT 1').get(test.server_id)?.id === test.id;
const setWaiting = (testId, text) => { db.prepare("UPDATE restore_test_steps SET detail=? WHERE test_id=? AND step='check_space' AND detail IS NOT ?").run(text, testId, text); };
const WAITS = {
  line: { inLine: true, text: 'Waiting for another restore test on the test server.', ended: 'Other restore tests on the test server went first the whole time. Choose another test server for some apps.' },
  jobs: { inLine: true, text: 'Waiting for other jobs to finish.', ended: 'Other jobs went first the whole time. Run the test again when fewer jobs run.' },
  leftovers: { text: 'Waiting for the clean-up of an earlier restore test on the test server.', ended: 'An earlier restore test did not clean up the test server. Resolve it on the Jobs page.' },
  cleanup: { text: 'Waiting for a server clean-up on the test server.', ended: 'A server clean-up kept the test server busy. Run the test again.' },
  launch: { text: 'Waiting for an app launch on the test server.', ended: 'An app launch on the test server is not finished. Finish or remove it first.' },
  move: { text: 'Waiting for an app move on the test server.', ended: 'An app is being moved from or to the test server. Finish or cancel the move first.' },
  edit: { text: 'Waiting for a Safe Edit on the test server.', ended: 'A Safe Edit on the test server is not finished. Finish or undo it first.' },
  review: { text: 'Waiting for a recovery review of another job on the test server.', ended: 'Another job on the test server needs a recovery review. Finish it on the Jobs page.' },
  backup: { text: 'Waiting for a backup that is due on the test server.', ended: test => `A backup on the test server is always due before a ${test.limits.timeLimitMinutes}-minute test would finish. Lower the time limit in Advanced settings or choose another test server.` },
};
function waitOf(test) {
  const holder = heldBy(test.server_id);
  if (holder && holder !== test.id) return loadTest(holder).cleanup === 'failed' ? 'leftovers' : 'line';
  if (cleanupHeld(test.server_id)) return 'cleanup';
  if (launchHeld(test.server_id)) return 'launch';
  if (movingOn(test.server_id)) return 'move';
  if (editingOn(test.server_id)) return 'edit';
  if (reviewHolds(test)) return 'review';
  return backupDueOn(test.server_id, clock() + test.limits.timeLimitMinutes * 60000) ? 'backup' : null;
}
const withdraw = job => !job || db.prepare("UPDATE jobs SET status='completed',stage='cancelled',finished_at=? WHERE id=? AND status IN ('test_queued','test_waiting')").run(iso(clock()), job.id).changes === 1;
const WATCH_MS = 60_000, MAX_GAP_MS = 3600_000;
let watch = id();
function watchedWait(test, kind) {
  const at = clock(), last = test.progress.wait, same = last?.kind === kind, seen = last?.watch === watch && last.at <= at;
  const gap = seen ? Math.min(at - last.at, MAX_GAP_MS) : 0, wait = { kind, ms: same ? last.ms + gap : 0, total: (last?.total ?? 0) + gap, at, watch };
  if (!same || !seen || gap >= WATCH_MS) saveProgress(test, { wait });
  return wait;
}
function startOrWait(test, job) {
  const blocked = waitOf(test), kind = blocked ?? (job?.status === 'test_queued' ? 'jobs' : null), wait = WAITS[kind];
  setWaiting(test.id, wait?.text ?? null);
  if (!blocked && job?.status !== 'test_queued') { if (job) requeue(job); else ensureJob(test, 'check_space'); return; }
  if (blocked && job?.status === 'test_queued') db.prepare("UPDATE jobs SET status='test_waiting' WHERE id=? AND status='test_queued'").run(job.id);
  const counts = wait.inLine || nextInLine(test), { ms, total } = watchedWait(test, counts ? kind : 'behind');
  const sameReason = counts && ms >= (wait.inLine ? testTiming.lineHours : testTiming.blockedHours) * 3600_000;
  if (!sameReason && total < testTiming.lineHours * 3600_000 || !withdraw(job)) return;
  const ended = !sameReason ? `The last reason: ${wait.text}` : typeof wait.ended === 'function' ? wait.ended(test) : wait.ended;
  conclude(test, 'couldnt_run', { step: null, reason: `The test could not start within ${sameReason && !wait.inLine ? '24 hours' : '7 days'}. ${ended}` });
}
export function tickRestoreTests() {
  for (const { id: testId } of db.prepare("SELECT id FROM restore_tests WHERE result IS NULL OR cleanup='pending' ORDER BY created_at,id").all()) {
    try { advance(loadTest(testId)); } catch (error) { console.error(`Restore test ${testId} could not advance: ${error.code ?? error.name}`); }
  }
}
export function advanceRestoreTest(testId) {
  const test = loadTest(testId);
  if (test) advance(test);
  return test ? activeJob(testId)?.id ?? null : null;
}
function advance(test) {
  const job = activeJob(test.id);
  if (test.result === null) {
    if (!test.started_at && test.cancel_requested) {
      if (withdraw(job)) conclude(test, 'cancelled', { step: null, reason: 'The test was cancelled before it started.' });
      return;
    }
    if (!test.started_at) {
      if (job?.status !== 'test_running' && !deploymentHeld(db)) startOrWait(test, job);
      return;
    }
    if (job && job.status !== 'test_waiting') return;
    if (test.cancel_requested) { conclude(test, 'cancelled', { reason: 'The test was cancelled.' }); return; }
    if (clock() >= Date.parse(test.deadline_at)) { conclude(test, 'couldnt_run', { reason: `Test couldn't finish: time limit (${test.limits.timeLimitMinutes} minutes). Raise it in Advanced.` }); return; }
    if (test.step === 'check_health' && (test.progress.nextPollAt ?? 0) > clock()) return;
    if (job) { requeue(job); return; }
    ensureJob(test, test.step);
    return;
  }
  if (test.cleanup === 'pending' && !job && (!test.cleanup_next_at || Date.parse(test.cleanup_next_at) <= clock())) ensureJob(test, 'clean_up');
}

jobRunners['restore-test'] = executeRestoreTestJob;
export async function executeRestoreTestJob(job) {
  const { testId, step } = JSON.parse(job.details || '{}');
  let error = null;
  try {
    const test = loadTest(testId);
    if (!test) throw new Error('Restore test not found.');
    if (step === 'clean_up') await runCleanup(test);
    else if (test.result === null && (test.step === step || (step === 'check_space' && !test.started_at))) await runStep(test, step);
  } catch (caught) { error = plainReason(caught?.message, 'The restore test step failed.'); console.error(`Restore test ${testId} step ${step} failed: ${caught?.code ?? caught?.name}`); }
  const after = error ? null : loadTest(testId);
  if (after?.result === null && (step === 'check_health' ? after.step === step : !after.started_at)) db.prepare("UPDATE jobs SET status='test_waiting' WHERE id=? AND status='test_running'").run(job.id);
  else db.prepare("UPDATE jobs SET status=?,stage=?,finished_at=?,error=? WHERE id=? AND status='test_running'").run(error ? 'failed' : 'completed', error ? 'failed' : 'completed', iso(clock()), error, job.id);
}
async function guarded(test, work) {
  const controller = new AbortController(); let why = null;
  const check = () => {
    if (why) return;
    if (db.prepare('SELECT cancel_requested FROM restore_tests WHERE id=?').get(test.id)?.cancel_requested) why = 'cancelled';
    else if (test.deadline_at && clock() >= Date.parse(test.deadline_at)) why = 'time';
    if (why) controller.abort();
  };
  check();
  const timer = setInterval(check, testTiming.cancelPollMs);
  try { return await work(controller.signal); }
  catch (error) { if (why) throw Object.assign(new Error(why), { stopped: why }); throw error; }
  finally { clearInterval(timer); }
}
export function testRuntime(test) {
  try {
    const row = test.backup_id && db.prepare('SELECT manifest FROM backups WHERE id=?').get(test.backup_id);
    const runtime = JSON.parse(row?.manifest || '{}').runtime;
    return runtime && runtimeSchema.safeParse(runtime).success && !isRootfulDocker(runtime) ? runtime : null;
  } catch { return null; }
}
async function call(test, request, signal) {
  const options = LOCKED.has(request.operation) ? { keepStdinOpen: true, ...(signal ? { signal } : {}) } : {};
  const runtime = testRuntime(test), sent = runtime ? { ...request, runtime } : request;
  return testTransport.remote(server(test.server_id), LOCKED.has(request.operation) ? { ...sent, watchStdin: true } : sent, options);
}
const helperLimits = test => ({ memoryMb: test.limits.memoryMb, cpus: test.limits.cpus, internet: !!test.limits.internet });
function stopped(test, error) {
  if (error.stopped === 'cancelled') return conclude(loadTest(test.id), 'cancelled', { reason: 'The test was cancelled.' });
  return conclude(loadTest(test.id), 'couldnt_run', { reason: `Test couldn't finish: time limit (${test.limits.timeLimitMinutes} minutes). Raise it in Advanced.` });
}
const unreachable = error => error?.remoteReported ? plainReason(error.message) : 'The test server could not be reached.';
async function runStep(test, step) {
  if (step === 'check_space' && !test.started_at) {
    const at = clock(), blocked = waitOf(test);
    if (blocked) { setWaiting(test.id, WAITS[blocked].text); return; }
    try {
      transaction(() => {
        db.prepare("UPDATE restore_tests SET started_at=?,deadline_at=?,step='check_space' WHERE id=? AND started_at IS NULL").run(iso(at), iso(at + test.limits.timeLimitMinutes * 60000), test.id);
        setWaiting(test.id, null);
      });
    } catch (error) {
      if (/UNIQUE constraint failed: restore_tests\.server_id/.test(error.message)) return;
      throw error;
    }
    test = loadTest(test.id);
    audit('worker', 'restore_test.started', test.site_id, { test: test.id, server: test.server_id });
  }
  setStep(test.id, step, 'running');
  try { await guarded(test, signal => STEP_RUNNERS[step](test, signal)); }
  catch (error) {
    if (error.stopped) { stopped(test, error); return; }
    if (!error?.remoteReported && !error?.aborted && !error?.code) console.error(`Restore test ${test.id} step ${step} stopped: ${error?.name}`);
    conclude(loadTest(test.id), 'couldnt_run', { step, reason: unreachable(error) });
  }
}
function advanceTo(test, step, detail, progress = {}) {
  transaction(() => {
    setStep(test.id, step, 'done', detail);
    const next = NEXT[step];
    db.prepare('UPDATE restore_tests SET step=?,progress=? WHERE id=? AND result IS NULL').run(next, JSON.stringify({ ...test.progress, ...progress }), test.id);
  });
}
const addChecks = (test, checks) => { test.checks = cleanChecks([...(test.checks || []), ...(checks || [])]); db.prepare('UPDATE restore_tests SET checks=? WHERE id=? AND result IS NULL').run(JSON.stringify(test.checks), test.id); };
function verdict(test, step, answer) {
  if (answer?.outcome === 'ok') { addChecks(test, answer.checks); return true; }
  conclude(loadTest(test.id), answer?.outcome === 'failed' ? 'failed' : 'couldnt_run', { step, reason: answer?.reason, checks: answer?.checks });
  return false;
}
const STEP_RUNNERS = {
  async check_space(test, signal) {
    const backup = test.backup_id && db.prepare('SELECT * FROM backups WHERE id=?').get(test.backup_id);
    if (!backup) { conclude(test, 'couldnt_run', { step: 'check_space', reason: 'The backup was removed before the test started.' }); return; }
    const missing = test.limits.sourceTargetId ? copyChainProblem(backup.id, test.limits.sourceTargetId) : null;
    if (missing) { conclude(test, 'couldnt_run', { step: 'check_space', reason: missing }); return; }
    const manifest = JSON.parse(backup.manifest || '{}');
    const need = { bytes: chainSize(backup.id), kind: manifest.kind === 'static' ? 'static' : 'docker', containers: manifest.containers?.length || 1, grouped: (manifest.containers?.length || 0) > 1, architecture: manifest.kind === 'static' ? null : manifest.architecture ?? null, liveServer: !!test.limits.liveServer };
    const answer = await call(test, { operation: 'restore-test-check', testId: test.id, need, limits: helperLimits(test) }, signal);
    if (Number.isInteger(answer?.facts?.nproc) && answer.facts.nproc >= 1 && answer.facts.nproc <= 4096) db.prepare("UPDATE servers SET capabilities=json_set(COALESCE(capabilities,'{}'),'$.cpus',?) WHERE id=? AND json_valid(COALESCE(capabilities,'{}'))").run(answer.facts.nproc, test.server_id);
    const problem = answer?.problems?.[0] ?? (manifest.kind !== 'static' ? cpuProblem(test.limits.cpus, answer?.facts?.nproc) : null);
    if (problem || answer?.ok !== true) { conclude(loadTest(test.id), 'couldnt_run', { step: 'check_space', reason: problem ?? 'The test server did not pass Check space.' }); return; }
    advanceTo(test, 'check_space', null, { kind: need.kind, probeTools: !!answer.facts?.probeTools });
  },
  async copy_backup(test, signal) {
    db.prepare("UPDATE restore_tests SET cleanup='pending' WHERE id=? AND cleanup IS NULL").run(test.id);
    const target = server(test.server_id);
    const prepare = ({ chainLength } = {}) => call(test, { operation: 'restore-test-prepare', testId: test.id, deadline: Date.parse(test.deadline_at) / 1000, grace: Math.min(3600, Math.max(60, Math.round(testTiming.cleanupSeconds * testTiming.scale))), reaper: reaperSource, ...(chainLength ? { chainLength } : {}) }, signal);
    const sourceTargetId = test.limits.sourceTargetId ?? null;
    let upload;
    try { upload = await testTransport.upload(target, test.backup_id, null, { prepare, signal, ...(sourceTargetId ? { sourceTargetId } : {}) }); }
    catch (error) {
      if (signal.aborted) throw error;
      if (sourceTargetId && error?.code === 'copy_unavailable') {
        conclude(loadTest(test.id), 'couldnt_run', { step: 'copy_backup', reason: copyUnavailableReason(error, sourceTargetId) });
        return;
      }
      if (error?.files || error?.code === 'chain_broken') {
        const files = error.files ?? [], damaged = files.filter(file => file.state === 'damaged'), failed = damaged.length === files.length;
        if (failed || damaged.length) recordTestDamage(test, error.backupId, damaged, failed);
        if (!failed) conclude(loadTest(test.id), 'couldnt_run', { step: 'copy_backup', reason: unreadReason(error) });
        else conclude(loadTest(test.id), 'failed', { step: 'copy_backup', reason: error.code === 'chain_broken' ? error.message : 'The backup did not pass authentication (AES-256-GCM and its stored SHA256).', checks: [{ name: 'Backup authentic', kind: 'authentic', target: null, status: 'failed', detail: null }] });
        return;
      }
      conclude(loadTest(test.id), 'couldnt_run', { step: 'copy_backup', reason: error?.remoteReported ? plainReason(error.message) : 'The backup could not be copied to the test server.' });
      return;
    }
    addChecks(test, [{ name: 'Backup authentic', kind: 'authentic', target: null, status: 'passed', detail: 'AES-256-GCM and SHA256' }]);
    const source = sourceRecord(upload.source);
    advanceTo(test, 'copy_backup', source?.role === 'copy' ? `From the copy on ${source.name}` : null, { plaintextChecksum: upload.plaintextChecksum, ...(upload.chain ? { chain: upload.chain } : {}), ...(source ? { source } : {}) });
  },
  async restore_copy(test, signal) {
    const proof = provenKeys(db.prepare('SELECT manifest FROM backups WHERE id=?').get(test.backup_id)?.manifest), proven = proof.comparable ? proof.keys : [];
    const answer = await call(test, { operation: 'restore-test-run', phase: 'restore', testId: test.id, plaintextChecksum: test.progress.plaintextChecksum, ...(test.progress.chain ? { chain: test.progress.chain } : {}), limits: helperLimits(test), ...(proven.length ? { keys: restoredKeysRequest(proven, proof.serverId) } : {}) }, signal);
    if (!verdict(test, 'restore_copy', answer)) return;
    saveOwnership(test.id, answer.ownership);
    let keysVerified = [];
    if (proof.keys.length && !proof.comparable && answer.kind !== 'static') addChecks(test, [KEY_CHANGED_CHECK]);
    if (proven.length && answer.kind !== 'static') {
      const { check, verified, failed } = compareRestoredKeys(proven, answer.keys);
      if (failed) { conclude(loadTest(test.id), 'failed', { step: 'restore_copy', reason: 'An app key in the restored copy is missing or differs from the backup, so the restored app could not read its own data.', checks: [check] }); return; }
      addChecks(test, [check]); keysVerified = verified;
    }
    if (answer.kind === 'static') {
      advanceTo(test, 'restore_copy', null, { kind: 'static' });
      transaction(() => { for (const step of ['start_containers', 'check_health']) setStep(test.id, step, 'skipped', 'A static site has no containers.'); });
      conclude(loadTest(test.id), 'passed');
      return;
    }
    advanceTo(test, 'restore_copy', `${answer.containers} container${answer.containers === 1 ? '' : 's'}, ${answer.networkMode === 'internet' ? 'with internet, mail blocked' : 'no internet'}`, { kind: 'docker', running: answer.running, internet: answer.networkMode === 'internet', ...(keysVerified.length ? { keysVerified } : {}) });
  },
  async start_containers(test, signal) {
    const answer = await call(test, { operation: 'restore-test-run', phase: 'start', testId: test.id }, signal);
    if (!verdict(test, 'start_containers', answer)) return;
    const at = clock();
    advanceTo(test, 'start_containers', `${answer.started} started`, { startedAt: at, nextPollAt: at });
  },
  async check_health(test, signal) {
    const startedAt = test.progress.startedAt ?? clock();
    const final = clock() - startedAt >= testTiming.stableSeconds * 1000 * testTiming.scale;
    const answer = await call(test, { operation: 'restore-test-run', phase: 'poll', testId: test.id, final, stable: clock() > startedAt, ...(test.limits.probe ? { probe: test.limits.probe } : {}) }, signal);
    if (!verdict(test, 'check_health', answer)) return;
    if (!final) { saveProgress(test, { nextPollAt: clock() + testTiming.pollSeconds * 1000 * testTiming.scale, polls: (test.progress.polls ?? 0) + 1 }); return; }
    setStep(test.id, 'check_health', 'done', `${(answer.checks || []).filter(item => item.status === 'passed').length} checks passed`);
    conclude(loadTest(test.id), 'passed');
  },
};

async function runCleanup(test) {
  if (test.cleanup !== 'pending') return;
  setStep(test.id, 'clean_up', 'running');
  const limit = testTiming.cleanupSeconds * 1000 * testTiming.scale, controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limit);
  try {
    const removed = await call(test, { operation: 'restore-test-teardown', testId: test.id }, controller.signal);
    const status = await call(test, { operation: 'restore-test-status', testId: test.id });
    if (status?.present !== false) throw Object.assign(new Error('Clean-up left containers, networks, firewall rules or files on the test server.'), { remoteReported: true });
    transaction(() => {
      db.prepare("UPDATE restore_tests SET cleanup='done',cleanup_next_at=NULL WHERE id=? AND cleanup='pending'").run(test.id);
      setStep(test.id, 'clean_up', 'done', removed?.keptImages ? `${removed.keptImages} image${removed.keptImages === 1 ? '' : 's'} kept: another container uses it.` : null);
      audit('worker', 'restore_test.cleaned', test.site_id, { test: test.id, counts: removed?.counts ?? {}, keptImages: removed?.keptImages ?? 0 });
    });
  } catch (error) {
    const attempts = test.cleanup_attempts + 1, retries = testTiming.retryMinutes;
    const reason = error?.name === 'AbortError' || controller.signal.aborted ? 'Clean-up took longer than 10 minutes.' : unreachable(error);
    transaction(() => {
      if (attempts > retries.length) {
        db.prepare("UPDATE restore_tests SET cleanup='failed',cleanup_attempts=?,cleanup_next_at=NULL WHERE id=?").run(attempts, test.id);
        setStep(test.id, 'clean_up', 'failed', `${reason} The test server stays blocked until this is resolved.`);
        audit('worker', 'restore_test.cleanup_failed', test.site_id, { test: test.id, server: test.server_id, attempts });
      } else {
        const minutes = retries[attempts - 1];
        db.prepare('UPDATE restore_tests SET cleanup_attempts=?,cleanup_next_at=? WHERE id=?').run(attempts, iso(clock() + minutes * 60000 * testTiming.scale), test.id);
        setStep(test.id, 'clean_up', 'running', `${reason} DockNest tries again in ${minutes} minutes.`);
      }
    });
  } finally { clearTimeout(timer); }
}
export function retryRestoreTestCleanup(testId, actor) {
  const changed = db.prepare("UPDATE restore_tests SET cleanup='pending',cleanup_attempts=0,cleanup_next_at=NULL WHERE id=? AND cleanup='failed'").run(testId).changes;
  if (!changed) throw httpError(409, 'NOT_NEEDED', 'This test does not need clean-up.');
  audit(actor, 'restore_test.cleanup_retry', testId, {});
  return { cleanup: 'pending' };
}
export async function acknowledgeRestoreTestCleanup(testId, actor) {
  const test = loadTest(testId);
  if (!test || test.cleanup !== 'failed') throw httpError(409, 'NOT_NEEDED', 'This test does not need clean-up.');
  const status = await call(test, { operation: 'restore-test-status', testId });
  if (status?.present !== false) throw httpError(409, 'LEFTOVERS', 'The test server still has containers, networks, firewall rules or files from this test.');
  if (db.prepare("UPDATE restore_tests SET cleanup='acknowledged' WHERE id=? AND cleanup='failed'").run(testId).changes !== 1) throw httpError(409, 'NOT_NEEDED', 'This test does not need clean-up.');
  audit(actor, 'restore_test.recovery_acknowledged', test.site_id, { test: testId });
  return { cleanup: 'acknowledged' };
}

export function recoverInterruptedRestoreTests() {
  watch = id();
  for (const job of db.prepare("SELECT * FROM jobs WHERE type='restore-test' AND status='test_running'").all()) {
    db.prepare("UPDATE jobs SET status='failed',stage='failed',error='Worker interrupted; the restore test cleans up from its journal.',finished_at=? WHERE id=? AND status='test_running'").run(iso(clock()), job.id);
    const { testId, step } = JSON.parse(job.details || '{}');
    const test = testId && loadTest(testId);
    if (!test) continue;
    if (test.result === null && test.started_at) conclude(test, 'couldnt_run', { step, reason: 'DockNest restarted during this step, so the test stopped.' });
    else if (test.cleanup === 'pending') db.prepare('UPDATE restore_tests SET cleanup_next_at=NULL WHERE id=?').run(test.id);
  }
}

export function testState(test) {
  if (test.result === null) return test.started_at ? 'running' : 'queued';
  if (test.cleanup === 'pending') return 'cleaning';
  if (test.cleanup === 'failed') return 'needs_cleanup';
  return 'finished';
}
