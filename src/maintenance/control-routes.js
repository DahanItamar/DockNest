import express from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAdmin, userRateLimit } from '../auth.js';
import { deployMaintenance, setupMaintenance } from '../engine.js';
import { maintenanceStatus } from '../../shared/maintenance-status.js';
import { currentPages } from './current-page.js';
import { activeApps, requestChecks, requestPublish } from './checks.js';
import { enqueueMaintenance, changeLimit } from './control.js';
import { canOpenAnyway } from './state.js';

export const maintenanceControlRoutes = express.Router();
const MINUTE_MS = 60_000, SLOW_DOWN = 'Too many requests. Try again in a minute.', publishes = userRateLimit('maintenance-publish', 10, MINUTE_MS, SLOW_DOWN);
const switches = userRateLimit('maintenance-switch', 30, MINUTE_MS, SLOW_DOWN), limits = userRateLimit('maintenance-limit', 30, MINUTE_MS, SLOW_DOWN);
const checks = userRateLimit('maintenance-check', 12, MINUTE_MS, SLOW_DOWN), setups = userRateLimit('maintenance-setup', 10, MINUTE_MS, SLOW_DOWN);
const notFound = () => Object.assign(new Error('App not found.'), { status: 404 });
const minutes = z.number().int().min(5).max(1440).nullable();
const chosenApps = z.object({ siteIds: z.array(z.uuid()).min(1).max(500).optional() }).strict();
const switchBody = z.object({ enabled: z.boolean(), limitMinutes: minutes.optional(), publishFirst: z.boolean().optional(), openAnyway: z.literal(true).optional() }).strict().refine(body => !body.enabled || !body.openAnyway, 'openAnyway is only for turning maintenance off.');
const limitBody = z.object({ limitMinutes: minutes }).strict();
const appId = req => (db.prepare('SELECT id FROM sites WHERE id=?').get(req.params.id) ?? (() => { throw notFound(); })()).id;
function siteIdsOf(req) {
  const { siteIds } = chosenApps.parse(req.body ?? {});
  if (!siteIds) return null;
  const known = new Set(activeApps().map(site => site.id));
  if (siteIds.some(siteId => !known.has(siteId))) throw notFound();
  return [...new Set(siteIds)];
}

const WORK = "('running','move_running','edit_running','edit_waiting','heal_running')";
function waitingFor(job) {
  if (job?.status !== 'maintenance_queued') return null;
  const others = db.prepare(`SELECT status FROM jobs WHERE site_id=? AND id<>? AND (status='recovery_required' OR status IN ${WORK})`).all(job.site_id, job.id).map(row => row.status);
  if (others.some(status => status !== 'recovery_required')) return 'job';
  return others.length && job.action !== 'off' ? 'attention' : null;
}
function appView(site, row, current, admin) {
  const config = JSON.parse(site.config), isStatic = config.kind === 'static';
  const job = db.prepare("SELECT id,site_id,status,json_extract(details,'$.action') AS action FROM jobs WHERE site_id=? AND status IN ('maintenance_queued','maintenance_running')").get(site.id) ?? null;
  const attention = Boolean(row?.ends_at && !job && db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND status='recovery_required'").get(site.id));
  const { status, oldDesign, lastKnown } = maintenanceStatus({ isStatic, ready: row?.ready, on: row?.is_on, holder: row?.holder, checkedAt: row?.checked_at, checkError: row?.check_error, pageSha256: row?.page_sha256, currentSha256: current?.sha256 });
  return {
    siteId: site.id, name: site.name, status, oldDesign, lastKnown, onSince: row?.on_since ?? null, holder: row?.holder ?? null, checkedAt: row?.checked_at ?? null, triedAt: row?.tried_at ?? null, checkError: row?.check_error ?? null,
    limitMinutes: row?.limit_minutes ?? null, endsAt: row?.ends_at ?? null, endTries: row?.end_tries ?? 0, nextTryAt: row?.next_try_at ?? null, endError: row?.end_error === 'not_due' ? null : row?.end_error ?? null,
    request: row?.request ?? null, requestedAt: row?.requested_at ?? null, publishedAt: row?.published_at ?? null, publishError: row?.publish_error ?? null, setupError: row?.setup_error ?? null,
    nextCheckAt: row?.next_check_at ?? null, canOpenAnyway: row?.is_on !== 0 && canOpenAnyway(site.id), canSetUp: admin && !isStatic, job: job && { id: job.id, action: job.action, status: job.status }, waiting: waitingFor(job) ?? (attention && Date.parse(row.ends_at) <= Date.now() ? 'attention' : null),
  };
}
maintenanceControlRoutes.get('/maintenance/apps', async (req, res) => {
  const apps = activeApps(), rows = new Map(db.prepare('SELECT * FROM maintenance_state').all().map(row => [row.site_id, row]));
  const pages = await currentPages(apps.map(site => site.id)).catch(() => new Map());
  res.json({ apps: apps.map(site => appView(site, rows.get(site.id), pages.get(site.id), req.user.role === 'admin')) });
});
maintenanceControlRoutes.post('/maintenance/check', checks, (req, res) => res.status(202).json(requestChecks(siteIdsOf(req), req.user.id)));
maintenanceControlRoutes.post('/maintenance/publish', publishes, (req, res) => res.status(202).json(requestPublish(siteIdsOf(req), req.user.id)));
maintenanceControlRoutes.post('/sites/:id/maintenance', switches, (req, res) => {
  const siteId = appId(req), body = switchBody.parse(req.body);
  res.status(202).json(enqueueMaintenance(siteId, body, req.user.id));
});
maintenanceControlRoutes.patch('/sites/:id/maintenance/limit', limits, (req, res) => {
  const row = changeLimit(appId(req), limitBody.parse(req.body).limitMinutes, req.user.id);
  res.json({ limitMinutes: row.limit_minutes, endsAt: row.ends_at });
});
maintenanceControlRoutes.post('/sites/:id/maintenance/deploy', publishes, async (req, res) => res.json(await deployMaintenance(appId(req), req.user.id)));
maintenanceControlRoutes.post('/sites/:id/maintenance/setup', requireAdmin, setups, async (req, res) => res.json(await setupMaintenance(appId(req), req.user.id)));
