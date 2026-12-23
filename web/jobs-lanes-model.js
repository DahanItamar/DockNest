const RUNNING = new Set(['running', 'move_running', 'edit_running', 'test_running', 'domain_running', 'heal_running', 'maintenance_running']);
const WAITING = new Set(['queued', 'move_queued', 'edit_queued', 'test_queued', 'domain_queued', 'heal_queued', 'maintenance_queued']);
const detailsOf = job => job.details && typeof job.details === 'object' ? job.details : {};
const serversOf = (job, sites) => { const details = detailsOf(job); return [details.targetServerId ?? sites.find(site => site.id === job.siteId)?.serverId, details.sourceServerId].filter(Boolean); };
const older = (first, second) => first.createdAt < second.createdAt || (first.createdAt === second.createdAt && String(first.id) < String(second.id));
const QUEUED = new Set(['queued', 'move_queued', 'edit_queued', 'test_queued', 'domain_queued']);
const shares = (first, second, sites) => serversOf(first, sites).some(id => serversOf(second, sites).includes(id));
const recovering = (move, jobs, sites) => jobs.some(other => other.status === 'recovery_required' && (other.type !== 'backup' || other.siteId === move.siteId) && shares(other, move, sites));

export function waitingReason(job, jobs, sites, servers) {
  if (!WAITING.has(job.status)) return null;
  const mine = serversOf(job, sites);
  for (const other of jobs) {
    if (!RUNNING.has(other.status) || other.siteId !== job.siteId && (other.type === 'maintenance' || job.type === 'maintenance')) continue;
    const shared = serversOf(other, sites).find(id => mine.includes(id));
    if (shared) return { kind: 'running', siteId: other.siteId, serverName: servers.find(server => server.id === shared)?.name ?? 'the same server' };
  }
  for (const other of jobs) {
    if (!QUEUED.has(job.status) || other.id === job.id || !QUEUED.has(other.status) || !detailsOf(other).sourceServerId || !older(other, job) || recovering(other, jobs, sites)) continue;
    if (serversOf(other, sites).some(id => mine.includes(id))) return { kind: 'move', siteId: other.siteId };
  }
  return null;
}
const ACTIVE = new Set([...RUNNING, ...WAITING, 'edit_waiting', 'test_waiting']);
export const isActiveJob = job => ACTIVE.has(job.status);
export const jobPhase = job => RUNNING.has(job.status) ? 'running' : ACTIVE.has(job.status) ? 'waiting' : null;
export const laneCounts = jobs => ({ running: jobs.filter(job => RUNNING.has(job.status)).length, waiting: jobs.filter(job => ACTIVE.has(job.status) && !RUNNING.has(job.status)).length });
