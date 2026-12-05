import { db, id, audit } from '../db.js';
import { transport, jobRunners, siteInfo } from '../engine.js';
import { takeCertificates } from '../alerts/certificates.js';
import { recordRouting, checkDomains, siteDomains, moveDomains, domainClock } from './check.js';

const iso = () => new Date(domainClock.now()).toISOString();
const ROUTES_FAILED = 'DockNest could not read the proxy routes on a server. Test the server connection, then check again.';
const CHECK_FAILED = 'DockNest read the proxy routes but could not finish the check (DNS or Cloudflare). Check again in a minute.';

export function enqueueDomainCheck(siteId, domain, actor) {
  const waiting = db.prepare("SELECT id FROM jobs WHERE site_id=? AND type='domain-check' AND status='domain_queued' AND (json_extract(details,'$.domain') IS NULL OR json_extract(details,'$.domain')=?)").get(siteId, domain ?? '');
  if (waiting) return { jobId: waiting.id, status: 'queued' };
  const jobId = id();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'domain-check','domain_queued','queued',?,?)").run(jobId, siteId, iso(), JSON.stringify(domain ? { domain } : {}));
  audit(actor, 'domain.check', siteId, domain ? { domain } : {});
  return { jobId, status: 'queued' };
}

async function readRoutes(server) {
  const answer = await transport.remote(server, { operation: 'domain-routes' });
  recordRouting(server.id, answer);
  takeCertificates({ serverId: server.id }, answer);
}
async function executeDomainCheck(job) {
  let details = {}; try { details = JSON.parse(job.details || '{}'); } catch { details = {}; }
  let error = null;
  try {
    const { server } = siteInfo(job.site_id);
    await readRoutes(server);
    const { viaProxy } = await moveDomains(job.site_id, server.id);
    for (const serverId of new Set(viaProxy.filter(item => !details.domain || item.domain === details.domain).map(item => item.serverId))) {
      const proxy = db.prepare('SELECT * FROM servers WHERE id=?').get(serverId);
      if (proxy) await readRoutes(proxy);
    }
  } catch { error = ROUTES_FAILED; }
  if (!error) {
    try { await checkDomains(details.domain ? [details.domain] : await siteDomains(job.site_id), { trigger: 'manual', force: true }); }
    catch { error = CHECK_FAILED; }
  }
  db.prepare("UPDATE jobs SET status=?,stage=?,finished_at=?,error=? WHERE id=? AND status='domain_running'").run(error ? 'failed' : 'completed', error ? 'failed' : 'completed', iso(), error, job.id);
}
jobRunners['domain-check'] = executeDomainCheck;

export function recoverInterruptedDomainChecks() {
  db.prepare("UPDATE jobs SET status='failed',stage='failed',error='Worker interrupted. Check again.',finished_at=? WHERE status='domain_running'").run(iso());
}
