import express from 'express';
import { db, audit } from '../db.js';
import { enqueueBackup, needsRecovery } from '../engine.js';
import { deploymentHeld } from '../deployment-hold.js';
import { runTestNow, TOO_MANY_MESSAGE } from '../restore-tests/scheduler.js';
import { recordRun, runOf, noteUse, spendRequest, spendTrigger } from './tokens.js';
import { DENIAL, auditDenied, createTokenGuards } from './gate.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIXED = {
  DEPLOYMENT_HOLD: [409, 'DockNest is busy with an update check. Try again in a few minutes.'],
  APP_BUSY: [409, 'This app is busy with other work. Try again when it finishes.'],
  NO_TEST_SERVER: [409, 'This app has no test server yet. Choose one in DockNest first.'],
  LIVE_SERVER_NOT_ALLOWED: [409, 'This app is set to test on its live server, which is not allowed. Change the test server in DockNest.'],
  TEST_ACTIVE: [409, 'This app already has a restore test that has not finished.'],
  TOO_MANY_TESTS: [429, TOO_MANY_MESSAGE],
  NO_BACKUP: [409, 'This app has no checked backup to test yet.'],
  NOT_STARTED: [409, 'DockNest could not start this now. Open DockNest to see why.'],
  BAD_REQUEST: [400, 'Send no body or an empty JSON object {}.'],
  RATE_LIMITED: [429, 'This API token sent too many requests. Try again later.'],
  FAILED: [500, 'DockNest could not finish this request.'],
};
const CODES = { SITE_BUSY: 'APP_BUSY', SITE_NEEDS_RECOVERY: 'APP_BUSY', SITE_MOVING: 'APP_BUSY', SITE_EDITING: 'APP_BUSY', NO_VERIFIED_BACKUP: 'NO_BACKUP', NO_VERIFIED_COPY: 'NO_BACKUP', NO_TEST_SERVER: 'NO_TEST_SERVER', LIVE_SERVER_NOT_ALLOWED: 'LIVE_SERVER_NOT_ALLOWED', TEST_ACTIVE: 'TEST_ACTIVE', TOO_MANY_TESTS: 'TOO_MANY_TESTS' };
const refuse = (code, extra = {}) => Object.assign(new Error(code), { refusal: code, ...extra });
const send = (res, code, extra = {}) => { const [status, error] = FIXED[code]; return res.status(status).json({ error, code, ...extra }); };
export function refusalOf(error) {
  if (error?.refusal) return error.refusal;
  if (/^Deployment verification/.test(error?.message ?? '')) return 'DEPLOYMENT_HOLD';
  if (CODES[error?.code]) return CODES[error.code];
  if (/active (job|work)/i.test(error?.message ?? '')) return 'APP_BUSY';
  return error?.status && error.status < 500 ? 'NOT_STARTED' : 'FAILED';
}

const slowDown = (res, wait) => { res.set('Retry-After', String(wait)); return send(res, 'RATE_LIMITED'); };
const activeSite = siteId => db.prepare('SELECT * FROM sites WHERE id=? AND id NOT IN (SELECT site_id FROM site_archives)').get(siteId);
const sentBody = req => Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined;
const emptyObject = body => body !== null && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0;
const emptyBody = req => !sentBody(req) || (Boolean(req.is('application/json')) && emptyObject(req.body));
const STAGE = /^[a-z_]{1,32}$/;
const stageOf = value => STAGE.test(String(value ?? '')) ? value : null;
const BACKUP_REASONS = {
  failed: 'The backup did not finish. Open DockNest to see why.',
  recovery_required: 'The backup stopped part way. Open DockNest and review the app before you use it.',
  cancelled: 'The backup was cancelled.',
  skipped: 'The backup was skipped. Open DockNest to see why.',
};
const TEST_REASONS = {
  failed: 'The restored copy did not pass its checks. Open DockNest to see the details.',
  couldnt_run: 'The restore test could not run. Open DockNest to see why.',
  cancelled: 'The restore test was cancelled.',
};
const ROUTES = { backup: 'POST /api/automation/apps/:id/backup', 'restore-test': 'POST /api/automation/apps/:id/restore-test' };

function backupView(run) {
  const job = db.prepare('SELECT status,stage,started_at,finished_at FROM jobs WHERE id=?').get(run.job_id);
  if (!job) return { kind: 'backup', state: 'unknown', stage: null, startedAt: null, finishedAt: null, done: true, result: null, reason: null };
  const done = !['queued', 'running'].includes(job.status), result = job.status === 'completed' ? 'passed' : done ? 'failed' : null;
  return { kind: 'backup', state: stageOf(job.status), stage: stageOf(job.stage), startedAt: job.started_at, finishedAt: job.finished_at, done, result, reason: result === 'failed' ? BACKUP_REASONS[job.status] ?? BACKUP_REASONS.failed : null };
}
function testView(run) {
  const test = db.prepare('SELECT step,result,started_at,finished_at FROM restore_tests WHERE id=?').get(run.test_id);
  if (!test) return { kind: 'restore-test', state: 'unknown', stage: null, startedAt: null, finishedAt: null, done: true, result: null, reason: null };
  return { kind: 'restore-test', testId: run.test_id, state: test.result ? 'finished' : test.started_at ? 'running' : 'queued', stage: stageOf(test.step), startedAt: test.started_at, finishedAt: test.finished_at, done: test.result !== null, result: test.result, reason: test.result && test.result !== 'passed' ? TEST_REASONS[test.result] ?? TEST_REASONS.couldnt_run : null };
}

export function automationRoutes(guards = createTokenGuards()) {
  const router = express.Router();
  const deny = (req, res, reason, siteId = null) => {
    const wait = spendRequest(req.apiToken);
    if (wait) return slowDown(res, wait);
    auditDenied(guards, req, { tokenId: req.apiToken.id, name: req.apiToken.name, siteId, status: 403, reason });
    return res.status(403).json(DENIAL.SCOPE);
  };
  const badBody = (req, res) => { const wait = spendRequest(req.apiToken); return wait ? slowDown(res, wait) : send(res, 'BAD_REQUEST'); };
  router.use((req, res, next) => req.apiToken ? next() : res.status(401).json(DENIAL.INVALID));
  const body = express.json({ limit: '1kb' });
  const scope = kind => (req, res, next) => {
    const token = req.apiToken, siteId = String(req.params.id), known = UUID.test(siteId) ? siteId : null;
    if (!(kind === 'backup' ? token.canBackup : token.canTest)) return deny(req, res, 'action', known);
    if (!known || !token.sites.has(siteId) || !activeSite(siteId)) return deny(req, res, 'app', known);
    next();
  };
  const trigger = kind => (req, res) => {
    const token = req.apiToken, site = activeSite(String(req.params.id));
    if (!emptyBody(req)) return badBody(req, res);
    const wait = spendRequest(token) || spendTrigger(token);
    if (wait) return slowDown(res, wait);
    noteUse(token);
    const actor = 'token:' + token.id;
    try {
      if (deploymentHeld(db)) throw refuse('DEPLOYMENT_HOLD');
      if (kind === 'backup') {
        const { id: jobId } = enqueueBackup(site.id, actor);
        recordRun(token, { kind, jobId, siteId: site.id });
        audit(actor, 'api_token.used', token.id, { tokenId: token.id, name: token.name, route: ROUTES[kind], siteId: site.id, status: 202, jobId });
        return res.status(202).json({ jobId, statusUrl: '/api/automation/jobs/' + jobId });
      }
      const { id: testId, jobId } = runTestNow(site, { actor });
      recordRun(token, { kind, jobId, testId, siteId: site.id });
      audit(actor, 'api_token.used', token.id, { tokenId: token.id, name: token.name, route: ROUTES[kind], siteId: site.id, status: 202, testId });
      return res.status(202).json({ testId, jobId, statusUrl: '/api/automation/jobs/' + testId });
    } catch (error) {
      const code = refusalOf(error);
      if (code === 'FAILED') console.error(`API token ${token.id} request failed: ${error?.code ?? error?.name}`);
      audit(actor, 'api_token.used', token.id, { tokenId: token.id, name: token.name, route: ROUTES[kind], siteId: site.id, status: FIXED[code][0], refused: code });
      return send(res, code, error?.code === 'SITE_NEEDS_RECOVERY' ? { error: needsRecovery(), needsRecovery: true } : {});
    }
  };
  router.post('/apps/:id/backup', scope('backup'), body, trigger('backup'));
  router.post('/apps/:id/restore-test', scope('restore-test'), body, trigger('restore-test'));
  router.get('/jobs/:id', (req, res) => {
    const token = req.apiToken, runId = String(req.params.id);
    const run = UUID.test(runId) ? runOf(token, runId) : null;
    if (!run) return deny(req, res, 'run');
    const wait = spendRequest(token);
    if (wait) return slowDown(res, wait);
    noteUse(token);
    res.json(run.kind === 'backup' ? backupView(run) : testView(run));
  });
  router.use((req, res) => deny(req, res, 'route'));
  router.use((error, req, res, _next) => {
    if (error?.type === 'entity.too.large' || error?.type === 'entity.parse.failed' || error instanceof SyntaxError || error?.status === 400 || error?.status === 413 || error?.status === 415) return req.apiToken ? badBody(req, res) : send(res, 'BAD_REQUEST');
    console.error(`API token request failed: ${error?.code ?? error?.name}`);
    return send(res, 'FAILED');
  });
  return router;
}
