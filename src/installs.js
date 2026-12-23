import { z } from 'zod';
import { db, id, audit } from './db.js';
import { transport } from './engine.js';
import { HELD as TEST_HELD, heldBy } from './restore-tests/hold.js';
import { CLEANUP_HELD, cleanupHeld } from './cleanup-hold.js';
import { LAUNCH_HELD, launchHeld } from './launches/hold.js';
import { LANE_HELD } from './lane-holds.js';
import { RESERVED } from './job-claim.js';
import { EDIT_HELD } from './site-edits/hold.js';
import { INSTALL_PACKAGES, PACKAGE_MAP, installLabel, installSupported, installCommand, osFacts, installInfo, installErrorText, dockerNeed } from './install-plan.js';

export { INSTALL_PACKAGES, PACKAGE_MAP, installLabel, installSupported, installCommand, osFacts, installInfo };
const LABELS = Object.fromEntries(INSTALL_PACKAGES.map(name => [name, installLabel(name)]));

const httpError = (status, message, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const bodySchema = z.object({ package: z.enum(INSTALL_PACKAGES), siteId: z.uuid().optional() }).strict();
const ACTIVE_JOB = "('queued','running','recovery_required','move_queued','move_running')";
const ENDED_MOVE = "('draft','rolled_back','cancelled','failed','switched_back','cleaned')";

export const moveActive = serverId => !!db.prepare(`SELECT 1 FROM site_moves WHERE (source_server_id=? OR target_server_id=?) AND state NOT IN ${ENDED_MOVE}`).get(serverId, serverId);
export const installActive = serverId => !!db.prepare("SELECT 1 FROM server_installs WHERE server_id=? AND status IN ('queued','running')").get(serverId);

export function serverBusy(serverId) {
  return !!(
    db.prepare(`SELECT 1 FROM jobs j WHERE j.status IN ${ACTIVE_JOB} AND ? IN (COALESCE((SELECT server_id FROM sites WHERE id=j.site_id),''),COALESCE(json_extract(j.details,'$.targetServerId'),''),COALESCE(json_extract(j.details,'$.sourceServerId'),''))`).get(serverId)
    || moveActive(serverId)
    || db.prepare('SELECT 1 FROM site_edits WHERE server_id=? AND result IS NULL').get(serverId)
    || installActive(serverId)
    || heldBy(serverId)
    || cleanupHeld(serverId)
    || launchHeld(serverId)
  );
}

const plainRemote = (error, name) => (error?.hostKeyRejected ? `The saved host key for ${name} no longer matches. Check the server on the Servers page.` : `DockNest could not read ${name}. Test the connection on the Servers page.`);

function siteNeed(siteId) {
  if (!siteId) return {};
  const site = db.prepare('SELECT config FROM sites WHERE id=?').get(siteId);
  if (!site) throw httpError(404, 'App not found.');
  let config = {};
  try { config = JSON.parse(site.config); } catch {  }
  return dockerNeed(Array.isArray(config.containers) ? config.containers.length : 2);
}

export async function requestInstall(serverId, body, actor) {
  const { package: name, siteId } = bodySchema.parse(body ?? {});
  const server = db.prepare('SELECT * FROM servers WHERE id=?').get(serverId);
  if (!server) throw httpError(404, 'Server not found.');
  const need = siteNeed(siteId);
  const busy = () => httpError(409, `${server.name} is busy with another job. Try again when it finishes.`, 'SERVER_BUSY');
  if (serverBusy(server.id)) throw busy();
  let status;
  try { status = await transport.remote(server, { operation: 'install-status' }); }
  catch (error) { throw httpError(409, plainRemote(error, server.name), 'SERVER_UNREACHABLE'); }
  const info = installInfo(status, name, need);
  if (!info.supported) throw httpError(409, info.reason ?? `DockNest cannot install ${LABELS[name]} on ${server.name}. Use "Show command" or install it yourself.`, 'INSTALL_UNSUPPORTED');
  if (status?.installed?.[name] !== false) throw httpError(409, name === 'docker' ? installErrorText('DOCKER_NOT_RUNNING', name) : `${LABELS[name]} is already installed on ${server.name}.`, 'ALREADY_INSTALLED');
  if (serverBusy(server.id)) throw busy();
  const steps = [{ name: 'Connected', status: 'queued' }, { name: 'Package list updated', status: 'queued' }, { name: `Installing ${LABELS[name]}`, status: 'queued' }, { name: `Checking ${LABELS[name]} works`, status: 'queued' }];
  const jobId = id(), at = new Date().toISOString();
  db.prepare("INSERT INTO server_installs(id,server_id,package,status,stage,steps,actor,created_at) VALUES(?,?,?,'queued','queued',?,?,?)").run(jobId, server.id, name, JSON.stringify(steps), actor, at);
  audit(actor, 'server.install.requested', server.id, { package: name, job: jobId });
  return { job: { id: jobId } };
}

export function installJobView(row) {
  if (!row) return row;
  let steps = [];
  try { steps = JSON.parse(row.steps); } catch {  }
  return { id: row.id, site_id: null, type: 'install', status: row.status, stage: row.stage, created_at: row.created_at, started_at: row.started_at, finished_at: row.finished_at, error: row.error, details: { serverId: row.server_id, package: row.package, steps } };
}
export const findInstall = jobId => installJobView(db.prepare('SELECT * FROM server_installs WHERE id=?').get(jobId));

export function claimInstall({ look = false } = {}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const job = db.prepare(`SELECT i.* FROM server_installs i WHERE i.status='queued' AND NOT EXISTS (SELECT 1 FROM server_installs r WHERE r.server_id=i.server_id AND r.status='running') AND NOT EXISTS (SELECT 1 FROM site_moves m WHERE (m.source_server_id=i.server_id OR m.target_server_id=i.server_id) AND m.state NOT IN ${ENDED_MOVE}) AND NOT EXISTS (SELECT 1 FROM jobs a WHERE a.status IN ('running','recovery_required','move_running','test_running','domain_running','edit_running','edit_waiting','heal_running','maintenance_running') AND i.server_id IN (COALESCE((SELECT server_id FROM sites WHERE id=a.site_id),''),COALESCE(json_extract(a.details,'$.targetServerId'),''),COALESCE(json_extract(a.details,'$.sourceServerId'),''))) AND NOT EXISTS (SELECT 1 FROM restore_tests t WHERE t.server_id=i.server_id AND ${TEST_HELD}) AND NOT ${CLEANUP_HELD('i.server_id')} AND NOT ${LAUNCH_HELD('i.server_id')} AND NOT ${LANE_HELD('i.server_id')} AND NOT ${EDIT_HELD('i.server_id')} AND NOT ${RESERVED('i.server_id','i.created_at')} ORDER BY i.created_at LIMIT 1`).get();
    if (job) db.prepare("UPDATE server_installs SET status='running',stage='connecting',started_at=? WHERE id=?").run(new Date().toISOString(), job.id);
    db.exec(look ? 'ROLLBACK' : 'COMMIT');
    return job;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
export const claimableInstallExists = () => Boolean(db.prepare("SELECT 1 FROM server_installs WHERE status='queued'").get() && claimInstall({ look: true }));
export function failInterruptedInstalls(at = new Date().toISOString()) {
  db.prepare("UPDATE server_installs SET status='failed',stage='failed',error='DockNest stopped while installing. Check the server, then try again.',finished_at=? WHERE status='running'").run(at);
}

const STAGE_STEP = { connected: 0, update: 1, install: 2, verify: 3 };
const plainError = (error, name, label) => (error?.remoteReported ? installErrorText(String(error.message), label) : error?.hostKeyRejected ? `The saved host key for ${name} no longer matches.` : `The connection to ${name} failed or was lost. The install may still be finishing on the server; check it before trying again.`);

export async function executeInstall(job) {
  const server = db.prepare('SELECT * FROM servers WHERE id=?').get(job.server_id);
  let steps = JSON.parse(job.steps), current = 0, reached = false;
  const save = (status, stage, extra = {}) => {
    const fields = Object.keys(extra);
    db.prepare(`UPDATE server_installs SET steps=?,stage=?${status ? ',status=?' : ''}${fields.map(field => `,${field}=?`).join('')} WHERE id=? AND status='running'`).run(JSON.stringify(steps), stage, ...(status ? [status] : []), ...fields.map(field => extra[field]), job.id);
  };
  const mark = index => { steps = steps.map((step, position) => ({ ...step, status: position < index ? 'done' : position === index ? 'running' : 'queued' })); current = index; };
  mark(0); save(null, 'connecting');
  try {
    if (!server) throw Object.assign(new Error('GENERIC'), { remoteReported: true });
    await transport.remote(server, { operation: 'install', package: job.package }, stage => {
      const index = STAGE_STEP[stage];
      if (index === undefined || index < current) return;
      reached = true; mark(index); save(null, stage);
    });
    steps = steps.map(step => ({ ...step, status: 'done' }));
    save('completed', 'completed', { finished_at: new Date().toISOString() });
    audit('worker', 'server.install.completed', job.server_id, { package: job.package, job: job.id });
  } catch (error) {
    steps = steps.map((step, position) => ({ ...step, status: position < current ? 'done' : position === current ? 'failed' : 'queued' }));
    save('failed', 'failed', { finished_at: new Date().toISOString(), error: plainError(error, server?.name ?? 'the server', job.package) });
    audit('worker', 'server.install.failed', job.server_id, { package: job.package, job: job.id, reachedHelper: reached });
  }
}
