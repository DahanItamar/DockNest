import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { db, id, audit, transaction } from '../db.js';
import { deploymentHeld } from '../deployment-hold.js';
import { seal, open } from '../crypto.js';
import { transport, siteInfo, enqueueBackup, enqueueRestore, jobRunners, movingSite, busySite, lockedSite, needsRecovery, editingSite } from '../engine.js';
import { COPY, copySeconds, STEPS, LIMITS, POLL_PHASES, PHASE_STEP, stoppedText, REVIEW_CODES, REASONS, CHANGE_STORAGE_CODES, SAY, mountedFolder, movedFolder, UNDO, FIELD, ENV_KEY, ENV_REFUSED_PREFIX, stateFor, cancellable, reasonFor, helperCode, changesRecord, tabsUsed, sharedText, removedText, requiredText, passThroughText, unsetText, NO_UNDO, UNDO_MAX_BYTES, interruptedChange, finishProblem } from './state.js';
import { resolveInvocation, storedInvocation, allowedRoots, invocationHash, helperInvocation } from './invocation.js';
import { issueToken, takeToken } from './tokens.js';
import { reviewDiff, inlineSecretKeys } from './diff.js';
import { confirmKnownGood, safeEditItems } from '../keys-safe/scan.js';
import { checkAfterJob, maintenanceActive } from '../maintenance/state.js';

export const editTiming = { scale: 1, pollSeconds: 10, retrySeconds: [30, 60, 120, 300, 600, 900], stoppedSeconds: Array(17).fill(120), callSeconds: { 'edit-load': 120, 'edit-check': 180, 'edit-prepare': 1200, 'edit-apply': 600, 'edit-poll': 120, 'edit-rollback': 900, 'edit-finish': 300, 'edit-status': 120, discover: 120 } };
export const editTransport = {
  remote: (server, request, options) => transport.remote(server, request, () => {}, () => {}, options),
  enqueueRestore: (backupId, plan, actor) => enqueueRestore(backupId, plan, actor),
  now: () => Date.now(),
};
const clock = () => editTransport.now();
const iso = ms => new Date(ms).toISOString();
const httpError = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
const parseJson = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };
const atomic = fn => (db.isTransaction ? fn() : transaction(fn));
const editJobs = "type='site-edit' AND json_extract(details,'$.editId')=?";

export function loadEdit(editId) {
  const row = db.prepare('SELECT * FROM site_edits WHERE id=?').get(editId);
  return row ? { ...row, progress: parseJson(row.progress, {}), changes: parseJson(row.changes, {}), cancel_requested: !!row.cancel_requested, data_rollback: !!row.data_rollback } : null;
}
export const loadSteps = editId => db.prepare('SELECT * FROM site_edit_steps WHERE edit_id=?').all(editId).sort((a, b) => STEPS.indexOf(a.step) - STEPS.indexOf(b.step));
const plain = text => (text == null ? null : String(text).replace(/\s+/g, ' ').trim().slice(0, 300));
function setStep(editId, step, state, detail = null) {
  const at = iso(clock()), text = detail == null ? null : plain(detail).slice(0, 500);
  if (state === 'running') db.prepare('UPDATE site_edit_steps SET state=?,detail=COALESCE(?,detail),started_at=COALESCE(started_at,?),finished_at=NULL WHERE edit_id=? AND step=?').run(state, text, at, editId, step);
  else db.prepare('UPDATE site_edit_steps SET state=?,detail=COALESCE(?,detail),started_at=COALESCE(started_at,?),finished_at=? WHERE edit_id=? AND step=?').run(state, text, at, at, editId, step);
}
function save(edit, changes, row = {}) {
  edit.progress = { ...edit.progress, ...changes };
  const state = row.state ?? stateFor(edit.progress.phase, edit.progress.outcome, true);
  const sets = ['progress=?', 'state=?'], values = [JSON.stringify(edit.progress), state];
  for (const [column, value] of Object.entries(row)) if (column !== 'state') { sets.push(`${column}=?`); values.push(value); }
  db.prepare(`UPDATE site_edits SET ${sets.join(',')} WHERE id=? AND result IS NULL`).run(...values, edit.id);
  edit.state = state;
}
const moveTo = (edit, phase, changes = {}, row = {}) => save(edit, { phase, attempts: 0, nextAttemptAt: null, ...changes }, row);
const goFinish = (edit, outcome, { reason = null, failedStep = null } = {}) => moveTo(edit, 'finish', { outcome, reasonPending: reason, failedStep });
const goRollBack = (edit, reason, failedStep) => moveTo(edit, 'roll_back', { reasonPending: reason, failedStep });
function goAttention(edit, attentionStep, reason, code) {
  atomic(() => {
    moveTo(edit, 'attention', { attentionStep }, { reason: plain(reason), failed_step: PHASE_STEP[attentionStep] ?? 'roll_back' });
    if (PHASE_STEP[attentionStep]) setStep(edit.id, PHASE_STEP[attentionStep], 'failed', reason);
    audit('worker', 'site.edit.needs_attention', edit.site_id, { edit: edit.id, step: PHASE_STEP[attentionStep] ?? 'roll_back', ...(code ? { code } : {}), ...auditChanges(edit) });
    checkAfterJob(edit.site_id, true);
  });
}
const finishStuck = edit => { const [code, reason] = finishProblem(edit.progress); goAttention(edit, 'finish', reason, code); };
function stepStopped(edit, step) {
  if (step === 'finish') finishStuck(edit);
  else if (step === 'recover') goAttention(edit, 'recover', SAY.uncheckedWrite, 'unchecked');
  else if (step === 'check_health') atomic(() => { save(edit, { reasonPending: SAY.healthStopped, failedStep: 'check_health' }); setStep(edit.id, 'check_health', 'failed', SAY.healthStopped); goAttention(edit, 'roll_back', SAY.changeUnchecked, 'unconfirmed'); });
  else if (step === 'rollback_health') goAttention(edit, 'roll_back', SAY.previousUnchecked, 'unverified');
  else goAttention(edit, 'roll_back', SAY.rollbackFailed);
}
const auditChanges = edit => ({ fields: edit.changes?.changed ?? [], envKeys: edit.changes?.env ?? {}, files: edit.changes?.files ?? [] });

function conclude(edit, result, { failedStep = null, reason = null } = {}) {
  const at = iso(clock()), text = result === 'applied' ? null : plain(reason);
  return atomic(() => {
    const changed = db.prepare('UPDATE site_edits SET result=?,state=?,failed_step=?,reason=?,finished_at=?,progress=? WHERE id=? AND result IS NULL')
      .run(result, result === 'cancelled' ? 'cancelled' : 'done', failedStep, text, at, JSON.stringify({ ...edit.progress, phase: 'done' }), edit.id).changes;
    if (!changed) return false;
    db.prepare(`UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE ${editJobs} AND status IN ('edit_waiting','edit_queued')`).run(at, edit.id);
    wipePayloads(edit.id);
    settleUndo(edit, result);
    if (failedStep && result !== 'rolled_back') { const row = loadSteps(edit.id).find(step => step.step === failedStep); if (row && row.state !== 'failed') setStep(edit.id, failedStep, 'failed', text); }
    for (const row of loadSteps(edit.id)) if (['pending', 'running'].includes(row.state)) setStep(edit.id, row.step, 'skipped');
    audit('worker', 'site.edit.' + result, edit.site_id, { edit: edit.id, ...(failedStep ? { step: failedStep } : {}), ...(result === 'rolled_back' && interruptedChange(text) ? { code: 'interrupted' } : {}), ...auditChanges(edit) });
    checkAfterJob(edit.site_id, true);
    return true;
  });
}
function settleUndo(edit, result) {
  if (result !== 'applied') { db.prepare('DELETE FROM site_edit_undo WHERE edit_id=?').run(edit.id); return; }
  db.prepare('UPDATE site_edit_undo SET payload=NULL WHERE site_id=? AND edit_id<>? AND payload IS NOT NULL').run(edit.site_id, edit.id);
}
const wipePayloads = editId => db.prepare(`UPDATE jobs SET details=json_set(details,'$.payload',json('{}')) WHERE ${editJobs} AND json_type(details,'$.payload')='text'`).run(editId);

const activeJob = editId => db.prepare(`SELECT id,status,details FROM jobs WHERE ${editJobs} AND status IN ('edit_queued','edit_running','edit_waiting')`).get(editId);
function ensureJob(edit, phase, before = null) {
  const jobId = id();
  return atomic(() => {
    before?.();
    if (activeJob(edit.id)) return null;
    const previous = edit.job_id ? db.prepare('SELECT details FROM jobs WHERE id=?').get(edit.job_id) : null, from = parseJson(previous?.details, {});
    const payload = phase === 'prepare' && typeof from.payload === 'string' ? from.payload : undefined;
    const details = { editId: edit.id, step: phase, targetServerId: edit.server_id, invocation: from.invocation, allowedRoots: from.allowedRoots, services: from.services, ...(payload ? { payload } : {}) };
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'site-edit','edit_queued',?,?,?)").run(jobId, edit.site_id, phase, iso(clock()), JSON.stringify(details));
    if (edit.job_id) db.prepare("UPDATE jobs SET details=json_set(details,'$.payload',json('{}')) WHERE id=? AND json_type(details,'$.payload')='text'").run(edit.job_id);
    db.prepare('UPDATE site_edits SET job_id=? WHERE id=?').run(jobId, edit.id);
    edit.job_id = jobId;
    return jobId;
  });
}

export function tickSiteEdits() {
  for (const { id: editId } of db.prepare('SELECT id FROM site_edits WHERE result IS NULL ORDER BY created_at,id').all()) {
    try { advance(loadEdit(editId)); } catch (error) { console.error(`Safe Edit ${editId} could not advance: ${error.code ?? error.name}`); }
  }
}
export function advanceSiteEdit(editId) { const edit = loadEdit(editId); if (edit) advance(edit); }

function advance(edit) {
  if (!edit || edit.result !== null) return;
  const job = activeJob(edit.id), p = edit.progress, phase = p.phase;
  if (edit.cancel_requested && cancellable(edit)) {
    if (phase === 'backup') {
      if (p.backupJobId) db.prepare("UPDATE jobs SET status='completed',stage='cancelled',finished_at=? WHERE id=? AND status='queued'").run(iso(clock()), p.backupJobId);
      conclude(edit, 'cancelled', { reason: SAY.cancelled });
      return;
    }
    if (!job || (job.status === 'edit_queued' && db.prepare("UPDATE jobs SET status='completed',stage='cancelled',finished_at=? WHERE id=? AND status='edit_queued'").run(iso(clock()), job.id).changes === 1)) {
      if (p.prepareStarted) goFinish(edit, 'cancelled', { reason: SAY.cancelled }); else conclude(edit, 'cancelled', { reason: SAY.cancelled });
      return;
    }
  }
  if (phase === 'backup') { advanceBackup(edit, job); return; }
  if (phase === 'attention') { advanceAttention(edit); return; }
  if (job && job.status !== 'edit_waiting') return;
  if (phase === 'prepare' && !p.prepareStarted && deploymentHeld(db)) return;
  if ((p.nextAttemptAt ?? 0) > clock()) return;
  if (POLL_PHASES.includes(phase) && (p.nextPollAt ?? 0) > clock()) return;
  if (job) {
    if (parseJson(job.details, {}).step === phase) { db.prepare("UPDATE jobs SET status='edit_queued' WHERE id=? AND status='edit_waiting'").run(job.id); return; }
    db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE id=? AND status='edit_waiting'").run(iso(clock()), job.id);
  }
  ensureJob(edit, phase);
}

function advanceBackup(edit, job) {
  const p = edit.progress;
  if (db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(edit.site_id)) { conclude(edit, 'failed', { failedStep: 'backup', reason: SAY.siteGone }); return; }
  if (!p.backupJobId) {
    if (deploymentHeld(db)) return;
    let queued;
    try { queued = enqueueBackup(edit.site_id, 'edit:' + edit.id, { editId: edit.id }); }
    catch { return; }
    atomic(() => { save(edit, { backupJobId: queued.id }, { started_at: iso(clock()) }); setStep(edit.id, 'backup', 'running'); });
    return;
  }
  const backupJob = db.prepare('SELECT status FROM jobs WHERE id=?').get(p.backupJobId);
  if (!backupJob || ['failed', 'recovery_required'].includes(backupJob.status)) { conclude(edit, 'failed', { failedStep: 'backup', reason: SAY.backupFailed }); return; }
  if (backupJob.status !== 'completed') return;
  const backup = db.prepare('SELECT id FROM backups WHERE job_id=?').get(p.backupJobId);
  if (!backup) { conclude(edit, 'failed', { failedStep: 'backup', reason: SAY.backupFailed }); return; }
  ensureJob(edit, 'prepare', () => {
    if (job) db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE id=? AND status='edit_waiting'").run(iso(clock()), job.id);
    db.prepare('UPDATE site_edits SET backup_id=? WHERE id=?').run(backup.id, edit.id);
    setStep(edit.id, 'backup', 'done');
    moveTo(edit, 'prepare');
  });
}
function restoreJobState(jobId) { return jobId ? db.prepare('SELECT status FROM jobs WHERE id=?').get(jobId)?.status ?? 'failed' : null; }
function advanceAttention(edit) {
  const status = restoreJobState(edit.progress.restoreJobId);
  if (status === 'completed') { atomic(() => { goFinish(edit, 'failed', { failedStep: edit.failed_step ?? 'roll_back', reason: SAY.restoredBackup }); save(edit, { restoredBackup: true, keepMaintenance: true }); }); return; }
  else if (status && !['queued', 'running'].includes(status)) save(edit, { restoreJobId: null, restoreFailed: true });
}

async function call(server, request, limitSeconds = null) {
  const controller = new AbortController(), seconds = limitSeconds ?? editTiming.callSeconds[request.operation] ?? 120;
  const timer = setTimeout(() => controller.abort(), seconds * 1000 * editTiming.scale);
  try { return await editTransport.remote(server, { ...request, watchStdin: true }, { keepStdinOpen: true, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}
const largerBytes = (edit, bytes) => (Number.isSafeInteger(bytes) && bytes > (edit.progress.dataBytes ?? -1) ? { dataBytes: bytes } : {});
const applySeconds = edit => copySeconds(editTiming.callSeconds['edit-apply'], edit.progress.dataBytes, 1);
const rollbackSeconds = edit => copySeconds(editTiming.callSeconds['edit-rollback'], edit.progress.dataBytes, COPY.restoreFactor);
const classify = error => (error?.remoteReported ? { kind: 'remote', code: helperCode(error.helperCode) } : { kind: 'unreachable', code: null });
const openPayload = sealed => { if (typeof sealed !== 'string') return null; try { return JSON.parse(open(sealed)); } catch { return null; } };

function context(edit, details) {
  const server = db.prepare('SELECT * FROM servers WHERE id=?').get(edit.server_id);
  const invocation = details?.invocation, roots = details?.allowedRoots;
  if (!server || !invocation || !Array.isArray(roots)) return null;
  return { server, base: { editId: edit.id, siteId: edit.site_id, invocation, allowedRoots: roots, config: siteInfo(edit.site_id).site.config, sshPort: server.port }, services: details.services ?? [] };
}
const invocationUnchanged = (edit, ctx) => { const stored = storedInvocation(edit.site_id); return !!stored && invocationHash(stored) === edit.progress.invocationSha && JSON.stringify(helperInvocation(stored)) === JSON.stringify(ctx.base.invocation); };
function retryLater(edit, onGiveUp, delays = editTiming.retrySeconds) {
  const attempts = (edit.progress.attempts ?? 0) + 1;
  if (attempts > delays.length) { onGiveUp(); return; }
  save(edit, { attempts, nextAttemptAt: clock() + delays[attempts - 1] * 1000 * editTiming.scale });
}

jobRunners['site-edit'] = executeSiteEditJob;
export async function executeSiteEditJob(job) {
  const details = parseJson(job.details || '{}', {}), { editId, step } = details;
  let error = null;
  try {
    const edit = loadEdit(editId);
    if (edit && edit.result === null && edit.progress.phase === step && RUNNERS[step]) {
      const ctx = context(edit, details);
      if (!ctx) throw Object.assign(new Error('missing context'), { code: 'NO_CONTEXT' });
      await RUNNERS[step](edit, ctx, details, job);
    }
  } catch (caught) {
    error = 'The Safe Edit step could not run.';
    console.error(`Safe Edit ${editId} step ${step} failed: ${caught?.code ?? caught?.name}`);
    const edit = loadEdit(editId);
    if (edit?.result === null && edit.progress.phase === step) {
      if (['prepare'].includes(step) || (step === 'apply' && !edit.progress.applyStarted)) conclude(edit, 'failed', { failedStep: step, reason: SAY.applyFailed + ' Nothing was changed.' });
      else stepStopped(edit, step);
    }
  }
  const after = loadEdit(editId);
  if (!error && after?.result === null && POLL_PHASES.includes(step) && after.progress.phase === step) db.prepare("UPDATE jobs SET status='edit_waiting' WHERE id=? AND status='edit_running'").run(job.id);
  else db.prepare("UPDATE jobs SET status=?,stage=?,finished_at=?,error=? WHERE id=? AND status='edit_running'").run(error ? 'failed' : 'completed', error ? 'failed' : 'completed', iso(clock()), error, job.id);
}

const busyRetry = (edit, onGiveUp) => { retryLater(edit, onGiveUp); };
const failReason = (code, fallback) => (code === 'FILE_CHANGED' ? SAY.filesChangedDuringBackup : Object.hasOwn(REASONS, code) && !REVIEW_CODES.includes(code) ? REASONS[code] : code && REVIEW_CODES.includes(code) ? `${REASONS[code]} Nothing was changed.` : fallback);
const RUNNERS = {
  async prepare(edit, ctx, details) {
    const candidate = openPayload(details.payload);
    if (!candidate || !invocationUnchanged(edit, ctx)) { conclude(edit, 'failed', { failedStep: 'prepare', reason: candidate ? 'The app\'s Compose setup changed after the review. Nothing was changed.' : SAY.applyFailed + ' Nothing was changed.' }); return; }
    atomic(() => { save(edit, { prepareStarted: true }); setStep(edit.id, 'prepare', 'running'); });
    let answer;
    try { answer = await call(ctx.server, { ...ctx.base, operation: 'edit-prepare', files: candidate.files, env: candidate.env, ...(candidate.containerChanges ? { containerChanges: candidate.containerChanges } : {}), reviewedModelSha256: candidate.reviewedModelSha256 }); }
    catch (error) {
      const failure = classify(error), reason = failure.kind === 'unreachable' ? SAY.unreachableNothing : failReason(failure.code, SAY.applyFailed + ' Nothing was changed.');
      atomic(() => { setStep(edit.id, 'prepare', 'failed', reason); goFinish(edit, 'failed', { failedStep: 'prepare', reason }); });
      return;
    }
    if (answer?.ok !== true) {
      const code = helperCode(answer?.code), reason = failReason(code, SAY.applyFailed + ' Nothing was changed.') + mountedFolder(code, answer?.folders);
      if (code === 'SITE_BUSY') { busyRetry(edit, () => atomic(() => { setStep(edit.id, 'prepare', 'failed', REASONS.SITE_BUSY); goFinish(edit, 'failed', { failedStep: 'prepare', reason: REASONS.SITE_BUSY + ' Nothing was changed.' }); })); return; }
      atomic(() => { setStep(edit.id, 'prepare', 'failed', reason); goFinish(edit, 'failed', { failedStep: 'prepare', reason }); });
      return;
    }
    const pulled = Array.isArray(answer.pulled) ? answer.pulled.length : 0;
    atomic(() => {
      setStep(edit.id, 'prepare', 'done', pulled ? `${pulled} new image${pulled === 1 ? '' : 's'} pulled` : null);
      const fresh = loadEdit(edit.id);
      if (fresh.cancel_requested) goFinish(fresh, 'cancelled', { reason: SAY.cancelled }); else moveTo(fresh, 'apply', { reviewedModelSha256: candidate.reviewedModelSha256 });
    });
  },
  async apply(edit, ctx, details, job) {
    const reviewed = edit.progress.reviewedModelSha256;
    if (!reviewed || !invocationUnchanged(edit, ctx)) { goFinish(edit, 'failed', { failedStep: 'apply', reason: reviewed ? 'The app\'s Compose setup changed after the review. Nothing was changed.' : SAY.applyFailed + ' Nothing was changed.' }); return; }
    atomic(() => { save(edit, { applyStarted: true }); setStep(edit.id, 'apply', 'running'); });
    let answer, failure = null;
    try { answer = await call(ctx.server, { ...ctx.base, operation: 'edit-apply', reviewedModelSha256: reviewed }, applySeconds(edit)); }
    catch (error) { failure = classify(error); }
    finally { db.prepare("UPDATE jobs SET details=json_set(details,'$.payload',json('{}')) WHERE id=?").run(job.id); }
    if (!failure && answer?.ok !== true) failure = { kind: 'remote', code: helperCode(answer?.code), folders: answer?.folders };
    if (failure?.kind === 'unreachable') { moveTo(edit, 'recover', { interrupted: 'apply', recoverWhy: 'unreachable' }); return; }
    if (typeof answer?.dataCopy === 'boolean') save(edit, { dataCopy: answer.dataCopy, ...largerBytes(edit, answer.dataBytes) });
    if (failure) {
      const before = { DATA_COPY_SPACE: SAY.dataCopySpace, MAINTENANCE_FAILED: REASONS.MAINTENANCE_FAILED + ' Nothing was changed.', INVALID_REQUEST: REASONS.INVALID_REQUEST + ' Nothing was changed.', DATA_TOO_LARGE: REASONS.DATA_TOO_LARGE, DATA_UNREADABLE: REASONS.DATA_UNREADABLE, DATA_NOT_LOCAL: REASONS.DATA_NOT_LOCAL, ...Object.fromEntries(CHANGE_STORAGE_CODES.map(code => [code, `${REASONS[code]} Nothing was changed.${mountedFolder(code, failure.folders)}`])) };
      if (before[failure.code]) { const reason = before[failure.code]; atomic(() => { setStep(edit.id, 'apply', 'failed', reason); goFinish(edit, 'failed', { failedStep: 'apply', reason }); }); return; }
      if (failure.code === 'SITE_BUSY') { busyRetry(edit, () => moveTo(edit, 'recover', { interrupted: 'apply', recoverWhy: 'unreachable' })); return; }
      if (failure.code === 'NO_JOURNAL') { atomic(() => { setStep(edit.id, 'apply', 'failed', REASONS.NO_JOURNAL); goFinish(edit, 'failed', { failedStep: 'apply', reason: REASONS.NO_JOURNAL + ' Nothing was changed.' }); }); return; }
      if (failure.code === 'FILE_CHANGED') { atomic(() => { setStep(edit.id, 'apply', 'failed', SAY.filesChangedDuringBackup); goFinish(edit, 'failed', { failedStep: 'apply', reason: SAY.filesChangedDuringBackup }); }); return; }
      if (failure.code === 'APPLY_FAILED') { const reason = REASONS.APPLY_FAILED; atomic(() => { setStep(edit.id, 'apply', 'failed', reason); goRollBack(edit, reason, 'apply'); }); return; }
      moveTo(edit, 'recover', { interrupted: 'apply', recoverWhy: 'failed' });
      return;
    }
    const at = clock();
    atomic(() => { setStep(edit.id, 'apply', 'done'); setStep(edit.id, 'check_health', 'running'); moveTo(edit, 'check_health', { windowStartedAt: at, helperStartedAt: Number.isFinite(answer.startedAt) ? answer.startedAt : at / 1000, nextPollAt: at, dataCopy: answer.dataCopy === true, ...largerBytes(edit, answer.dataBytes) }); });
  },
  check_health: (edit, ctx) => poll(edit, ctx, 'check_health'),
  rollback_health: (edit, ctx) => poll(edit, ctx, 'rollback_health'),
  async roll_back(edit, ctx) {
    setStep(edit.id, 'roll_back', 'running');
    let answer;
    try { answer = await call(ctx.server, { ...ctx.base, operation: 'edit-rollback', restoreData: edit.data_rollback }, rollbackSeconds(edit)); }
    catch (error) {
      if (classify(error).kind === 'remote') { goAttention(edit, 'roll_back', SAY.rollbackFailed); return; }
      retryLater(edit, () => goAttention(edit, 'roll_back', `${SAY.unreachable} ${SAY.rollbackFailed}`, 'unreachable'));
      return;
    }
    if (typeof answer?.dataCopy === 'boolean') save(edit, { dataCopy: answer.dataCopy, ...largerBytes(edit, answer.dataBytes) });
    if (answer?.ok !== true) {
      if (helperCode(answer?.code) === 'SITE_BUSY') { busyRetry(edit, () => goAttention(edit, 'roll_back', SAY.rollbackFailed)); return; }
      const code = helperCode(answer?.code), said = { ROLLBACK_MOUNTED: SAY.rollbackMounted, ROLLBACK_MOVED: SAY.rollbackMoved, ROLLBACK_BLOCKED: SAY.rollbackBlocked, ROLLBACK_SEARCH: SAY.rollbackSearch, ROLLBACK_SILENT: SAY.rollbackSilent, FOLDER_MISSING: SAY.folderMissing + SAY.pressTryAgain }[code] ?? SAY.rollbackFailed;
      goAttention(edit, 'roll_back', said + mountedFolder(code, answer?.folders)); return;
    }
    const at = clock();
    moveTo(edit, 'rollback_health', { rolledBack: true, dataRestored: answer.dataRestored === true, movedFolder: movedFolder(answer.moved), windowStartedAt: at, helperStartedAt: at / 1000, nextPollAt: at });
  },
  async finish(edit, ctx) {
    setStep(edit.id, 'finish', 'running');
    const p = edit.progress;
    try {
      const answer = await call(ctx.server, { ...ctx.base, operation: 'edit-finish', ...(p.keepMaintenance ? { keepMaintenance: true } : {}) });
      if (answer?.ok === false) throw Object.assign(new Error('finish'), { remoteReported: true, stopped: ['FINISH_SILENT', 'FOLDER_MISSING'].includes(answer.code) ? { code: answer.code, folder: mountedFolder(answer.code, answer.folders) } : null });
    } catch (error) {
      const stopped = error.stopped ?? (error.remoteReported ? null : p.finishSilent ?? null), waiting = stopped !== null || p.finishSilent !== undefined;
      if (stopped || p.finishSilent) atomic(() => { save(edit, { finishSilent: stopped }); setStep(edit.id, 'finish', 'running', stopped ? stoppedText(stopped, SAY.retriesItself) : SAY.cleanupFailed); });
      retryLater(edit, () => {
        if (!p.applyStarted && ['failed', 'cancelled'].includes(p.outcome)) { setStep(edit.id, 'finish', 'failed', SAY.unreachable); conclude(edit, p.outcome, { failedStep: p.failedStep, reason: p.reasonPending }); }
        else finishStuck(edit);
      }, waiting ? editTiming.stoppedSeconds : editTiming.retrySeconds);
      return;
    }
    atomic(() => {
      save(edit, { dataCopy: false });
      setStep(edit.id, 'finish', 'done', p.finishSilent ? SAY.startedLater : '');
      if (p.outcome === 'rolled_back') setStep(edit.id, 'roll_back', 'done', (p.dataRestored ? 'Previous version and data back.' : 'Previous version back.') + (p.movedFolder ?? ''));
      conclude(edit, p.outcome, { failedStep: p.failedStep, reason: p.reasonPending });
    });
    if (p.outcome === 'applied') await confirmKnownGood(edit.site_id, { source: 'safe-edit', actor: 'edit:' + edit.id, only: safeEditItems(p.keysTrust), remote: (server, request) => editTransport.remote(server, request) }).catch(() => {});
  },
  async recover(edit, ctx) {
    const p = edit.progress, why = ['unreachable', 'failed'].includes(p.recoverWhy) ? p.recoverWhy : 'restart';
    let status;
    try { status = await call(ctx.server, { ...ctx.base, operation: 'edit-status' }); }
    catch { retryLater(edit, () => goAttention(edit, 'recover', `${SAY.unreachable} ${SAY.uncheckedWrite}`, 'unchecked')); return; }
    if (typeof status?.dataCopy === 'boolean') save(edit, { dataCopy: status.dataCopy });
    if (status?.ok === false || !['original', 'none', 'candidate', 'mixed'].includes(status?.files)) { retryLater(edit, () => goAttention(edit, 'recover', SAY.uncheckedWrite, 'unchecked')); return; }
    const step = p.interrupted === 'prepare' ? 'prepare' : 'apply';
    if (status?.files === 'original' || status?.files === 'none') {
      const reason = why === 'unreachable' ? SAY.unreachableNothing : why === 'failed' ? SAY.applyFailed + ' Nothing was changed.' : SAY.restartedNothing;
      atomic(() => { setStep(edit.id, step, 'failed', reason); goFinish(edit, 'failed', { failedStep: step, reason }); });
      return;
    }
    const reason = why === 'unreachable' ? SAY.unreachableUndone : why === 'failed' ? SAY.applyFailedUndone : SAY.restartedUndone;
    atomic(() => { setStep(edit.id, step, 'failed', reason); goRollBack(edit, reason, step); });
  },
};

async function poll(edit, ctx, phase) {
  const p = edit.progress, now = clock(), limitMs = edit.time_limit_seconds * 1000 * editTiming.scale, elapsed = now - (p.windowStartedAt ?? now), final = elapsed >= limitMs;
  const healthUrl = siteInfo(edit.site_id).site.config.healthUrl || undefined;
  let answer;
  try { answer = await call(ctx.server, { ...ctx.base, operation: 'edit-poll', services: ctx.services, ...(healthUrl ? { healthUrl } : {}), windowStartedAt: p.helperStartedAt, timeLimitSeconds: edit.time_limit_seconds, final }); }
  catch { answer = null; }
  if (answer?.ok === false || (answer && !['waiting', 'healthy', 'unhealthy'].includes(answer.state))) answer = null;
  if (!answer && final) answer = { state: 'unhealthy', unreachable: true };
  if (answer?.state === 'healthy') {
    const seconds = Number.isInteger(answer.healthSeconds) && answer.healthSeconds >= 0 ? answer.healthSeconds : Math.round(elapsed / 1000);
    atomic(() => {
      if (phase === 'check_health') { save(edit, {}, { health_seconds: seconds }); setStep(edit.id, 'check_health', 'done', `Healthy after ${seconds} s`); goFinish(edit, 'applied'); }
      else goFinish(edit, 'rolled_back', { reason: p.reasonPending, failedStep: p.failedStep });
    });
    return;
  }
  if (answer?.state === 'unhealthy' || (final && answer)) {
    const reason = answer.unreachable ? SAY.uncheckedHealth : SAY.unhealthy(edit.time_limit_seconds);
    if (phase === 'check_health') atomic(() => { setStep(edit.id, 'check_health', 'failed', reason); goRollBack(edit, reason, 'check_health'); });
    else if (answer.unreachable) goAttention(edit, 'roll_back', SAY.previousUnchecked, 'unverified');
    else goAttention(edit, 'roll_back', SAY.previousUnhealthy, 'unhealthy');
    return;
  }
  save(edit, { nextPollAt: now + editTiming.pollSeconds * 1000 * editTiming.scale, polls: (p.polls ?? 0) + 1 });
}

export function recoverInterruptedSiteEdits() {
  for (const job of db.prepare("SELECT * FROM jobs WHERE type='site-edit' AND status='edit_running'").all()) {
    db.prepare("UPDATE jobs SET status='failed',stage='failed',error='Worker interrupted; the Safe Edit resumes from its journal.',finished_at=? WHERE id=? AND status='edit_running'").run(iso(clock()), job.id);
    const { editId, step } = parseJson(job.details || '{}', {}), edit = editId && loadEdit(editId);
    if (!edit || edit.result !== null || edit.progress.phase !== step) continue;
    if (['prepare', 'apply'].includes(step)) moveTo(edit, 'recover', { interrupted: step, recoverWhy: 'restart' });
  }
}

const siteFor = siteId => {
  const site = db.prepare('SELECT * FROM sites WHERE id=?').get(siteId);
  if (!site) throw httpError(404, 'NOT_FOUND', 'App not found.');
  if (db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(siteId)) throw httpError(409, 'SITE_ARCHIVED', 'This app was removed from active apps.');
  const config = parseJson(site.config, {});
  if (config.kind === 'static') throw httpError(409, 'NOT_EDITABLE', 'A static site has no containers to edit.');
  const server = db.prepare('SELECT * FROM servers WHERE id=?').get(site.server_id);
  if (!server) throw httpError(404, 'NOT_FOUND', 'Server not found.');
  return { site: { ...site, config }, server };
};
const unreachableError = () => httpError(502, 'SERVER_UNREACHABLE', 'The server could not be reached. Try again.');
async function editContext(siteId) {
  const { site, server } = siteFor(siteId);
  let resolved;
  try { resolved = await resolveInvocation(site, server, target => call(target, { operation: 'discover' })); }
  catch (error) { if (error.status) throw error; throw unreachableError(); }
  if (resolved.problem) throw httpError(422, 'NOT_EDITABLE', resolved.problem);
  const config = siteInfo(site.id).site.config, found = allowedRoots(site.config, resolved);
  const roots = found.length ? found : [config.maintenance.directory];
  return { site, server, resolved, base: { editId: id(), siteId: site.id, invocation: helperInvocation(resolved), allowedRoots: roots, config, sshPort: server.port }, roots };
}
const refusal = (code, folders) => (code === 'SITE_BUSY' ? httpError(409, 'SITE_BUSY', REASONS.SITE_BUSY) : httpError(422, code ?? 'NOT_EDITABLE', reasonFor(code, REASONS.NOT_EDITABLE) + mountedFolder(code, folders)));
async function helperRead(server, request, { refusalIsAnswer = false } = {}) {
  let answer;
  try { answer = await call(server, request); }
  catch (error) {
    const failure = classify(error);
    if (failure.kind === 'remote') throw refusal(failure.code);
    throw unreachableError();
  }
  if (answer?.ok === false && !refusalIsAnswer) throw refusal(helperCode(answer.code), answer.folders);
  return answer;
}

const TAB_REASONS = Object.freeze({ EDIT_IN_COMPOSE: 'Edit this in Compose.', AMBIGUOUS: 'Edit this in Compose.', NO_COMPOSE: 'This app has no Compose file to edit.', NO_ENV: 'This app has no environment file.', SERVICE_FROZEN: REASONS.SERVICE_FROZEN, COMPOSE_TOO_OLD: REASONS.COMPOSE_TOO_OLD, FILE_TOO_LARGE: REASONS.FILE_TOO_LARGE, IMAGE_FROM_ENV: 'This image is set in Environment. Edit it there.' });
const str = (value, max = 512) => (typeof value === 'string' ? value.slice(0, max) : '');
const portNumber = value => { const number = typeof value === 'string' && /^\d{1,5}$/.test(value) ? Number(value) : value; return Number.isInteger(number) && number >= 1 && number <= 65535 ? number : null; };
const location = value => (value && typeof value.file === 'string' && Number.isInteger(value.line) && value.line >= 1 ? { file: value.file, line: value.line } : null);
function normalizeLoad(answer) {
  const files = (Array.isArray(answer?.files) ? answer.files : []).filter(file => typeof file?.path === 'string').map(file => ({ path: file.path, inode: Number.isFinite(file.inode) ? file.inode : null, sha256: /^[0-9a-f]{64}$/.test(file.sha256 ?? '') ? file.sha256 : null, text: typeof file.text === 'string' && /^[0-9a-f]{64}$/.test(file.sha256 ?? '') ? file.text : null }));
  const env = (Array.isArray(answer?.env) ? answer.env : []).filter(item => typeof item?.file === 'string').map(item => ({ file: item.file, keys: (Array.isArray(item.keys) ? item.keys : []).filter(key => typeof key === 'string' && ENV_KEY.test(key)).map(key => ({ key, set: true })) }));
  const services = (Array.isArray(answer?.services) ? answer.services : []).filter(item => typeof item?.name === 'string').map(item => ({ name: str(item.name, 128), image: str(item.image), ports: (Array.isArray(item.ports) ? item.ports : []).map(port => ({ host: portNumber(port?.host), container: portNumber(port?.container), protocol: port?.protocol === 'udp' ? 'udp' : 'tcp', hostIp: str(port?.hostIp, 64), at: location(port?.at), ...(helperCode(port?.reason) ? { reason: helperCode(port.reason) } : {}) })), frozen: !!item.frozen, healthcheck: !!item.healthcheck, imageAt: location(item.imageAt), imageReason: helperCode(item.imageReason), imageVariable: typeof item.imageVariable === 'string' && ENV_KEY.test(item.imageVariable) ? item.imageVariable : null }));
  const usable = Object.fromEntries(['compose', 'env', 'ports', 'image'].map(tab => [tab, !!answer?.usable?.[tab]]));
  const reasons = {};
  for (const [tab, code] of Object.entries(answer?.reasons ?? {})) if (['compose', 'env', 'ports', 'image'].includes(tab)) { const known = helperCode(code); { const variable = tab === 'image' && known === 'IMAGE_FROM_ENV' && typeof answer?.variables?.image === 'string' && ENV_KEY.test(answer.variables.image) ? answer.variables.image : null; reasons[tab] = { code: known ?? 'UNAVAILABLE', message: variable ? `Edit ${variable} in Environment.` : TAB_REASONS[known] ?? (known && Object.hasOwn(REASONS, known) ? REASONS[known] : 'Not available for this app.'), ...(variable ? { variable } : {}) }; } }
  return { files, env, services, usable, reasons, composeVersion: str(answer?.composeVersion, 32) || null };
}

export async function editView(siteId) {
  const ctx = await editContext(siteId);
  const loaded = normalizeLoad(await helperRead(ctx.server, { ...ctx.base, operation: 'edit-load' }));
  const active = editingSite(siteId);
  return { siteId, kind: ctx.resolved.kind, composeVersion: loaded.composeVersion, files: loaded.files, env: loaded.env, services: loaded.services, usable: loaded.usable, reasons: loaded.reasons, healthUrl: !!ctx.site.config.healthUrl, timeLimit: { ...LIMITS.timeLimit }, limits: { fileBytes: LIMITS.fileBytes, envKeys: LIMITS.envKeys, valueBytes: LIMITS.valueBytes }, active: active ? { id: active.id, state: active.state } : null };
}

function refuse(code, field, message = REASONS[code]) { return httpError(422, code, message, field ? { field } : {}); }
export function checkEnvEntries(env) {
  const seen = new Set();
  for (const entry of env) {
    if (!ENV_KEY.test(entry.key)) throw refuse('ENV_REFUSED', `env.${String(entry.key).slice(0, 60).replace(/[^A-Za-z0-9_]/g, '_')}`, 'Environment keys use letters, digits and underscores, and do not start with a digit.');
    if (ENV_REFUSED_PREFIX.test(entry.key)) throw refuse('ENV_REFUSED', `env.${entry.key}`, 'Keys starting with COMPOSE_, DOCKER_ or BUILDKIT_ cannot be set here: they would change how Docker runs the app.');
    if (!entry.remove && /[\r\n\0]/.test(entry.value ?? '')) throw refuse('ENV_REFUSED', `env.${entry.key}`, 'Environment values cannot hold line breaks.');
    if (!entry.remove && Buffer.byteLength(entry.value ?? '', 'utf8') > LIMITS.valueBytes) throw refuse('ENV_REFUSED', `env.${entry.key}`, 'Environment values are at most 8 KB.');
    const key = entry.file + '\0' + entry.key;
    if (seen.has(key)) throw refuse('ENV_REFUSED', `env.${entry.key}`, 'Each environment key can change once per review.');
    seen.add(key);
  }
}

export async function reviewSiteEdit(siteId, body, { userId, sessionHash }, { undo = null } = {}) {
  let files = body.files ?? [];
  const env = body.env ?? [], containerChanges = body.containerChanges ?? null;
  checkEnvEntries(env);
  const ctx = await editContext(siteId);
  const loaded = normalizeLoad(await helperRead(ctx.server, { ...ctx.base, operation: 'edit-load' }));
  const envFiles = new Set(loaded.env.map(item => item.file)), byPath = new Map(loaded.files.map(file => [file.path, file]));
  if (undo) {
    files = undo.files.map(item => {
      const current = byPath.get(item.path);
      if (!current || !current.sha256 || current.sha256 !== item.afterSha) throw httpError(409, 'UNDO_CHANGED', UNDO.changed);
      return { path: item.path, sha256: current.sha256, text: item.before };
    });
  }
  for (const file of files) {
    const original = byPath.get(file.path);
    if (!original || envFiles.has(file.path)) throw refuse('PATH_REFUSED', 'files', 'Only the app\'s own Compose files can be edited here.');
    if (!original.sha256 || original.sha256 !== file.sha256) throw refuse('FILE_CHANGED', 'files');
  }
  const changedFiles = files.filter(file => byPath.get(file.path).text !== file.text);
  const existing = new Map(loaded.env.map(item => [item.file, new Set(item.keys.map(key => key.key))]));
  for (const entry of env) if (!existing.has(entry.file)) throw refuse('PATH_REFUSED', 'env', 'Only the app\'s own environment files can be edited here.');
  const envChanges = env.filter(entry => !entry.remove || existing.get(entry.file).has(entry.key));
  if (containerChanges && ctx.resolved.kind !== 'container') throw refuse('NOT_EDITABLE', 'containerChanges', 'Ports and image of a Compose app change in its Compose file.');
  if (!changedFiles.length && !envChanges.length && !containerChanges) throw httpError(422, 'NO_CHANGES', 'Nothing changed.');
  const request = { ...ctx.base, operation: 'edit-check', ...(undo ? { checkUnsetRefs: true } : {}), files: changedFiles.map(({ path, sha256, text }) => ({ path, sha256, text })), env: envChanges.map(entry => (entry.remove ? { file: entry.file, key: entry.key, remove: true } : { file: entry.file, key: entry.key, value: entry.value })), ...(containerChanges ? { containerChanges } : {}) };
  const answer = await helperRead(ctx.server, request, { refusalIsAnswer: true });
  if (answer?.ok !== true) {
    const code = helperCode(answer?.code), known = code && REVIEW_CODES.includes(code) ? code : 'COMPOSE_INVALID';
    if (code === 'SITE_BUSY') throw refusal(code);
    throw httpError(422, known, REASONS[known] + mountedFolder(known, answer?.folders), typeof answer?.field === 'string' && FIELD.test(answer.field) ? { field: answer.field } : {});
  }
  const verdict = answer.verdict ?? {};
  const hashes = (Array.isArray(verdict.hashes) ? verdict.hashes : []).filter(item => typeof item?.path === 'string').map(item => ({ path: item.path, before: str(item.before, 64), after: str(item.after, 64) }));
  const changed = (Array.isArray(verdict.changed) ? verdict.changed : []).filter(path => typeof path === 'string' && FIELD.test(path));
  const envChanged = { added: [], replaced: [], removed: [] };
  for (const entry of envChanges) envChanged[entry.remove ? 'removed' : existing.get(entry.file).has(entry.key) ? 'replaced' : 'added'].push(entry.key);
  const newPorts = (Array.isArray(verdict.newPorts) ? verdict.newPorts : []).filter(port => Number.isInteger(port?.host)).map(port => ({ host: port.host, allAddresses: !!port.allAddresses }));
  const imageChanged = !!verdict.imageChanged, reviewedModelSha256 = str(verdict.reviewedModelSha256, 64);
  if (!/^[0-9a-f]{64}$/.test(reviewedModelSha256)) throw httpError(422, 'COMPOSE_INVALID', REASONS.COMPOSE_INVALID);
  const dataBytes = imageChanged && Number.isSafeInteger(verdict.dataBytes) && verdict.dataBytes >= 0 ? verdict.dataBytes : null;
  const tabs = tabsUsed({ files: changedFiles, env: envChanges, changed: [...changed, ...(containerChanges?.image ? ['container.image'] : []), ...(containerChanges?.ports ? ['container.ports'] : [])] });
  const healthChecks = loaded.services.some(service => service.healthcheck), healthUrl = !!ctx.site.config.healthUrl;
  const warnings = [];
  for (const port of newPorts) if (port.allAddresses) warnings.push({ code: 'PUBLIC_PORT', port: port.host, message: `Port ${port.host} is reachable from the internet.` });
  const nameOf = file => (file === 'container' ? null : posix.basename(file));
  const mentions = key => new RegExp('\\$\\{?' + key + '(?![A-Za-z0-9_])');
  const composeTexts = loaded.files.map(file => ({ path: file.path, text: changedFiles.find(item => item.path === file.path)?.text ?? file.text })).filter(item => typeof item.text === 'string');
  const known = new Set(loaded.services.map(service => service.name));
  for (const entry of envChanges.filter(item => item.remove)) {
    const use = verdict.envUse?.[entry.key];
    if (ctx.resolved.kind === 'compose' && (!use || typeof use !== 'object')) throw httpError(422, 'COMPOSE_INVALID', REASONS.COMPOSE_INVALID, { field: `env.${entry.key}` });
    if (use?.required === true) throw refuse('ENV_REQUIRED', `env.${entry.key}`, requiredText(entry.key, posix.basename(composeTexts.find(item => mentions(entry.key).test(item.text))?.path ?? 'the Compose file')));
    const readers = [...new Set(Array.isArray(use?.services) ? use.services.filter(name => typeof name === 'string' && known.has(name)) : [])].slice(0, 20);
    const passing = [...new Set(Array.isArray(use?.passThrough) ? use.passThrough.filter(name => known.has(name)) : [])].slice(0, 20);
    if (passing.length) { warnings.push({ code: 'ENV_PASSTHROUGH', key: entry.key, services: passing, message: passThroughText(entry.key, passing) }); continue; }
    warnings.push(readers.length > 1 ? { code: 'ENV_SHARED', key: entry.key, services: readers, message: sharedText(entry.key, readers) } : { code: 'ENV_REMOVED', key: entry.key, message: removedText(entry.key, nameOf(entry.file)) });
  }
  if (undo) {
    if (!Array.isArray(verdict.unsetRefs)) throw httpError(422, 'COMPOSE_INVALID', REASONS.COMPOSE_INVALID);
    const missing = verdict.unsetRefs.find(name => typeof name === 'string' && ENV_KEY.test(name));
    if (missing) throw refuse('ENV_REQUIRED', `env.${missing}`, unsetText(missing));
  }
  const secretKeys = [...new Set(changedFiles.flatMap(file => inlineSecretKeys(file.text)))];
  if (secretKeys.length) warnings.push({ code: 'INLINE_SECRETS', keys: secretKeys.slice(0, 20), message: 'Move secrets to Environment: they are safer there.' });
  if (dataBytes !== null && dataBytes >= 1024 ** 3) warnings.push({ code: 'LARGE_DATA_COPY', bytes: dataBytes, message: 'The safety copy of the data is large, so the change takes longer and needs that much free disk space.' });
  if (!healthChecks && !healthUrl) warnings.push({ code: 'NO_HEALTH_CHECK', message: 'This app has no health check or health URL, so only "running and stable" counts.' });
  const summary = { tabs, changed, envChanged, imageChanged, dataRollback: imageChanged, dataBytes, maintenance: true, newPorts, health: healthUrl ? 'url' : healthChecks ? 'docker' : 'running', timeLimitSeconds: LIMITS.timeLimit.default, files: hashes };
  const diff = reviewDiff({ originals: loaded.files, files: changedFiles, env: envChanges.map(entry => ({ ...entry, existed: existing.get(entry.file).has(entry.key) })) });
  const undoFiles = changedFiles.map(file => ({ path: file.path, before: byPath.get(file.path).text, afterSha: createHash('sha256').update(file.text, 'utf8').digest('hex') }));
  let keepUndo = undoFiles;
  if (Buffer.byteLength(JSON.stringify({ files: undoFiles }), 'utf8') > UNDO_MAX_BYTES) { keepUndo = []; warnings.push({ code: 'NO_UNDO', message: NO_UNDO }); }
  const candidate = { files: request.files, env: request.env, ...(containerChanges ? { containerChanges } : {}), reviewedModelSha256, originalHashes: hashes.map(({ path, before }) => ({ path, before })), undoFiles: keepUndo };
  const keysTrust = { written: [...new Set([...hashes.map(item => item.path), ...envChanges.map(entry => entry.file).filter(file => file !== 'container')])], recreated: ctx.resolved.kind === 'compose' ? [...new Set(changed.map(path => /^services\.([^.[\]]+)/.exec(path)?.[1]).filter(Boolean))] : loaded.services.map(service => service.name), project: ctx.base.invocation?.project ?? null };
  const meta = { keysTrust, dataBytes, invocationSha: invocationHash(ctx.resolved), invocation: ctx.base.invocation, allowedRoots: ctx.roots, services: loaded.services.map(service => service.name), changes: changesRecord({ tabs, changed, envChanged, hashes, imageChanged, undoOf: undo?.edit.id }), imageChanged, undoOf: undo?.edit.id ?? null };
  const { token, expiresAt } = issueToken({ userId, sessionHash, siteId, hashes, candidate, meta });
  return { token, expiresAt: iso(expiresAt), diff, summary, warnings };
}

export function applySiteEdit(siteId, { token, timeLimitSeconds = LIMITS.timeLimit.default }, { userId, sessionHash }) {
  const { site } = siteFor(siteId);
  const taken = takeToken(token, { userId, sessionHash, siteId });
  const editId = id(), jobId = id(), at = iso(clock()), { meta, candidate: { undoFiles = [], ...candidate } } = taken;
  try {
    atomic(() => {
      if (deploymentHeld(db)) throw httpError(409, 'DEPLOYMENT_HOLD', 'An update is in progress. Try again when it finishes.');
      if (movingSite(siteId)) throw httpError(409, 'MOVE_RUNNING', 'This app is being moved. Wait for the move to finish first.');
      if (editingSite(siteId)) throw httpError(409, 'EDIT_RUNNING', 'This app already has a change in progress.');
      if (lockedSite(siteId)) throw httpError(409, 'SITE_NEEDS_RECOVERY', needsRecovery());
      if (busySite(siteId)) throw httpError(409, 'SITE_BUSY', 'This app is busy with a backup or restore. Try again when it finishes.');
      if (maintenanceActive(siteId)) throw httpError(409, 'SITE_BUSY', 'Maintenance of this app is being switched on or off. Try again in a minute.');
      const recent = db.prepare('SELECT COUNT(*) AS n FROM site_edits WHERE site_id=? AND created_at>?').get(siteId, iso(clock() - 3600_000)).n;
      if (recent >= LIMITS.editsPerHour) throw httpError(429, 'RATE_LIMITED', 'This app had 10 changes in the last hour. Try again later.');
      const stored = storedInvocation(siteId);
      if (!stored || invocationHash(stored) !== meta.invocationSha) throw httpError(409, 'REVIEW_EXPIRED', 'The app\'s Compose setup changed. Review the change again.');
      if (meta.undoOf && !undoStateOf(loadEdit(meta.undoOf))?.available) throw httpError(409, 'REVIEW_EXPIRED', 'The app changed since this review. Review the undo again.');
      db.prepare("INSERT INTO site_edits(id,site_id,server_id,state,changes,progress,time_limit_seconds,data_rollback,created_by,created_at) VALUES(?,?,?,'queued',?,?,?,?,?,?)")
        .run(editId, siteId, site.server_id, JSON.stringify(meta.changes), JSON.stringify({ phase: 'backup', invocationSha: meta.invocationSha, keysTrust: meta.keysTrust, ...(Number.isSafeInteger(meta.dataBytes) ? { dataBytes: meta.dataBytes } : {}) }), timeLimitSeconds, meta.imageChanged ? 1 : 0, userId, at);
      for (const step of STEPS) db.prepare("INSERT INTO site_edit_steps(edit_id,step,state) VALUES(?,?,'pending')").run(editId, step);
      const details = { editId, step: 'backup', targetServerId: site.server_id, invocation: meta.invocation, allowedRoots: meta.allowedRoots, services: meta.services, payload: seal(JSON.stringify(candidate)) };
      db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'site-edit','edit_waiting','backup',?,?)").run(jobId, siteId, at, JSON.stringify(details));
      db.prepare('UPDATE site_edits SET job_id=? WHERE id=?').run(jobId, editId);
      if (undoFiles.length) db.prepare('INSERT INTO site_edit_undo(edit_id,site_id,payload,created_at) VALUES(?,?,?,?)').run(editId, siteId, seal(JSON.stringify({ files: undoFiles }), `site_edit_undo:${editId}:${siteId}`), at);
      audit(userId, 'site.edit.requested', siteId, { edit: editId, ...(meta.undoOf ? { undoOf: meta.undoOf } : {}), tabs: meta.changes.tabs, fields: meta.changes.changed, envKeys: meta.changes.env, files: meta.changes.files, dataRollback: !!meta.imageChanged, timeLimitSeconds });
    });
  } catch (error) {
    if (/UNIQUE constraint failed: site_edits\.site_id/.test(error.message)) { taken.restore(); throw httpError(409, 'EDIT_RUNNING', 'This app already has a change in progress.'); }
    if (['DEPLOYMENT_HOLD', 'MOVE_RUNNING', 'EDIT_RUNNING', 'SITE_NEEDS_RECOVERY', 'SITE_BUSY', 'RATE_LIMITED'].includes(error.code)) taken.restore();
    throw error;
  }
  return { edit: { id: editId } };
}

export function undoStateOf(edit) {
  if (!edit || edit.result !== 'applied' || !db.prepare('SELECT 1 FROM site_edit_undo WHERE edit_id=?').get(edit.id)) return null;
  const newer = db.prepare("SELECT created_at,finished_at FROM site_edits WHERE site_id=? AND result='applied' AND (created_at,id)>(?,?) ORDER BY created_at DESC,id DESC LIMIT 1").get(edit.site_id, edit.created_at, edit.id);
  if (newer) return { available: false, newerAt: newer.finished_at ?? newer.created_at };
  return db.prepare('SELECT payload FROM site_edit_undo WHERE edit_id=? AND payload IS NOT NULL').get(edit.id) ? { available: true } : null;
}
export async function reviewUndoSiteEdit(editId, bound) {
  const target = editFor(editId), state = undoStateOf(target);
  if (!state) throw httpError(409, 'UNDO_UNAVAILABLE', UNDO.unavailable);
  if (!state.available) throw httpError(409, 'UNDO_NEWER', UNDO.newer, { newerAt: state.newerAt });
  const payload = parseJson(open(db.prepare('SELECT payload FROM site_edit_undo WHERE edit_id=?').get(target.id).payload, `site_edit_undo:${target.id}:${target.site_id}`), null);
  if (!Array.isArray(payload?.files) || !payload.files.length) throw httpError(409, 'UNDO_UNAVAILABLE', UNDO.unavailable);
  return { ...(await reviewSiteEdit(target.site_id, {}, bound, { undo: { edit: target, files: payload.files } })), undoOf: target.id };
}
const editFor = editId => loadEdit(String(editId)) ?? (() => { throw httpError(404, 'NOT_FOUND', 'Safe Edit not found.'); })();
export function cancelSiteEdit(editId, actor) {
  const edit = editFor(editId);
  if (edit.result !== null) throw httpError(409, 'EDIT_FINISHED', 'This change has already finished.');
  if (!cancellable(edit)) throw httpError(409, 'CANCEL_TOO_LATE', 'The change is being applied, so it can no longer be cancelled. If it does not come up, it is undone by itself.');
  if (db.prepare('UPDATE site_edits SET cancel_requested=1 WHERE id=? AND result IS NULL AND cancel_requested=0').run(edit.id).changes) audit(actor, 'site.edit.cancel_requested', edit.site_id, { edit: edit.id });
  advanceSiteEdit(edit.id);
  return { cancelRequested: true };
}
const restoreRunning = edit => ['queued', 'running'].includes(restoreJobState(edit.progress.restoreJobId) ?? '');
export function retrySiteEdit(editId, actor) {
  const edit = editFor(editId);
  if (edit.state !== 'needs_attention' || !edit.progress.attentionStep) throw httpError(409, 'NOT_NEEDED', 'This change does not need your attention.');
  if (restoreRunning(edit)) throw httpError(409, 'RESTORE_RUNNING', 'The backup is being restored. Wait for it to finish.');
  const phase = edit.progress.attentionStep;
  atomic(() => {
    moveTo(edit, phase === 'finish' ? 'finish' : phase === 'recover' ? 'recover' : 'roll_back', { attentionStep: null, restoreFailed: false });
    audit(actor, 'site.edit.retry', edit.site_id, { edit: edit.id, step: PHASE_STEP[phase] ?? 'roll_back' });
  });
  advanceSiteEdit(edit.id);
  return { edit: { id: edit.id, state: loadEdit(edit.id).state } };
}
export async function restoreSiteEditBackup(editId, actor) {
  const edit = editFor(editId);
  if (edit.state !== 'needs_attention') throw httpError(409, 'NOT_NEEDED', 'This change does not need your attention.');
  if (!edit.backup_id) throw httpError(409, 'NO_BACKUP', 'The backup from before the change is no longer available.');
  if (restoreRunning(edit)) throw httpError(409, 'RESTORE_RUNNING', 'The backup is already being restored.');
  let queued;
  try { queued = await editTransport.enqueueRestore(edit.backup_id, { serverId: edit.server_id, mode: 'new-copy' }, 'edit:' + edit.id); }
  catch (error) { throw httpError(409, 'RESTORE_REFUSED', error?.status === 409 && typeof error.message === 'string' && error.message.length <= 200 ? error.message : 'The backup could not be restored right now. Try again.'); }
  atomic(() => { save(loadEdit(edit.id), { restoreJobId: queued.id, restoreFailed: false }); audit(actor, 'site.edit.restore_backup', edit.site_id, { edit: edit.id, backup: edit.backup_id, job: queued.id }); });
  return { restore: { jobId: queued.id } };
}
