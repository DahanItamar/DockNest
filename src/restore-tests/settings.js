import { z } from 'zod';
import { db, audit } from '../db.js';
import { validateLimits, LIMIT_DEFAULTS } from './limits.js';
import { testTransport } from './engine.js';
import { siteCopyTargets, targetSummary } from '../site-storage.js';

export const CADENCE_DAYS = Object.freeze({ daily: 1, weekly: 7, monthly: 30 });
export const AFTER_BACKUP_MS = 30 * 60_000;
const DAY_MS = 86_400_000;
const httpError = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
const iso = ms => new Date(ms).toISOString();

const container = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
const probePath = z.string().max(200).regex(/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*$/, 'The health check path must start with / and use plain URL characters.');
const probeSchema = z.object({ service: container.nullable().optional(), port: z.number().int().min(1).max(65535).nullable().optional(), path: probePath.optional() }).strict()
  .transform(value => ({ service: value.service ?? null, port: value.port ?? null, path: value.path || '/' }));
export const settingsInput = z.object({
  enabled: z.boolean(), cadence: z.enum(['daily', 'weekly', 'monthly']), serverId: z.uuid().nullable(),
  allowLiveServer: z.boolean().default(false), allowInternet: z.boolean().default(false),
  timeLimitMinutes: z.number().default(LIMIT_DEFAULTS.timeLimitMinutes), memoryMb: z.number().default(LIMIT_DEFAULTS.memoryMb), cpus: z.number().default(LIMIT_DEFAULTS.cpus),
  probe: probeSchema.nullable().default(null),
  sourceTargetId: z.string().min(1).max(64).nullable().optional(),
}).strict();

const parseProbe = text => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
export const settingsRow = siteId => db.prepare('SELECT * FROM restore_test_settings WHERE site_id=?').get(siteId) ?? null;
export function settingsView(row) {
  if (!row) return { enabled: false, cadence: 'weekly', serverId: null, allowLiveServer: false, allowInternet: false, ...LIMIT_DEFAULTS, probe: null, sourceTargetId: null, nextDueAt: null, skipReason: null };
  return { enabled: row.enabled === 1, cadence: row.cadence, serverId: row.server_id, allowLiveServer: row.allow_live_server === 1, allowInternet: row.allow_internet === 1, timeLimitMinutes: row.time_limit_minutes, memoryMb: row.memory_mb, cpus: row.cpus, probe: parseProbe(row.probe), sourceTargetId: row.source_target_id ?? null, nextDueAt: row.next_due_at, skipReason: row.skip_reason };
}

export function serverCpus(server) {
  let facts; try { facts = typeof server?.capabilities === 'string' ? JSON.parse(server.capabilities) : server?.capabilities; } catch { facts = null; }
  const value = Number(facts?.cpus ?? facts?.cpuCount ?? facts?.nproc);
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function firstDueAt(siteId, cadence, nowMs = testTransport.now()) {
  const policy = db.prepare('SELECT enabled,next_run FROM policies WHERE site_id=?').get(siteId);
  const next = policy?.enabled === 1 && policy.next_run ? Date.parse(policy.next_run) : NaN;
  return iso(Number.isFinite(next) && next + AFTER_BACKUP_MS > nowMs ? next + AFTER_BACKUP_MS : nowMs + CADENCE_DAYS[cadence] * DAY_MS);
}
export function followingDueAt(dueAt, cadence, nowMs = testTransport.now()) {
  const step = CADENCE_DAYS[cadence] * DAY_MS;
  let next = Date.parse(dueAt);
  if (!Number.isFinite(next)) next = nowMs;
  while (next <= nowMs) next += step;
  return iso(next);
}

export function saveSettings(site, input, { actor, recentlyVerified }) {
  const parsed = settingsInput.safeParse(input);
  if (!parsed.success) throw httpError(400, 'INVALID', parsed.error.issues[0]?.message || 'The settings are not valid.');
  const data = parsed.data, limits = validateLimits({ timeLimitMinutes: data.timeLimitMinutes, memoryMb: data.memoryMb, cpus: data.cpus });
  const previous = settingsRow(site.id), before = settingsView(previous);
  const server = data.serverId ? db.prepare('SELECT * FROM servers WHERE id=?').get(data.serverId) : null;
  if (data.serverId && !server) throw httpError(400, 'INVALID', 'Choose a connected server.');
  if (data.enabled && !server) throw httpError(409, 'TEST_SERVER_REQUIRED', 'Choose a test server first.');
  const live = !!server && server.id === site.server_id;
  if (live && !data.allowLiveServer) throw httpError(409, 'LIVE_SERVER_NOT_ALLOWED', 'This is the app’s own server. Allow live server to test on it.');
  const allowLiveServer = live && data.allowLiveServer;
  const liveBefore = before.allowLiveServer && before.serverId === site.server_id;
  if (((allowLiveServer && !liveBefore) || (data.allowInternet && !before.allowInternet)) && !recentlyVerified)
    throw httpError(403, 'REVERIFY_REQUIRED', 'Confirm it is you before allowing the live server or internet for restore tests.');
  const kind = typeof site.config === 'string' ? JSON.parse(site.config || '{}').kind : site.config?.kind;
  if (data.probe && kind === 'static') throw httpError(409, 'PROBE_STATIC', 'A static site has no container for a web check.');
  const cpus = serverCpus(server);
  if (cpus && limits.cpus > cpus) throw httpError(409, 'CPUS_ABOVE_SERVER', `The test server has ${cpus} CPU${cpus === 1 ? '' : 's'}, so it cannot give each container ${limits.cpus}. Lower the CPU limit.`);
  const probe = data.probe ? JSON.stringify(data.probe) : null;
  if (probe && probe.length > 512) throw httpError(400, 'INVALID', 'The web check settings are too long.');
  const savedGone = !!before.sourceTargetId && !targetSummary(before.sourceTargetId);
  let sourceTargetId = data.sourceTargetId === undefined ? before.sourceTargetId : data.sourceTargetId;
  if (savedGone && sourceTargetId === before.sourceTargetId && (data.sourceTargetId === undefined || !data.enabled)) sourceTargetId = null;
  if (sourceTargetId && !(siteCopyTargets(site.id).some(row => row.target_id === sourceTargetId) || (sourceTargetId === before.sourceTargetId && targetSummary(sourceTargetId))))
    throw httpError(400, 'INVALID', 'Choose one of this app’s copy destinations, or the main storage.', { field: 'sourceTargetId' });
  const nowMs = testTransport.now();
  const nextDueAt = !data.enabled ? null : before.enabled && before.cadence === data.cadence && previous?.next_due_at ? previous.next_due_at : firstDueAt(site.id, data.cadence, nowMs);
  const next = { enabled: data.enabled, cadence: data.cadence, serverId: server?.id ?? null, allowLiveServer, allowInternet: data.allowInternet, ...limits, probe: data.probe, sourceTargetId: sourceTargetId ?? null };
  const changed = Object.keys(next).filter(field => JSON.stringify(next[field]) !== JSON.stringify(before[field]));
  db.prepare(`INSERT INTO restore_test_settings(site_id,enabled,cadence,server_id,allow_live_server,allow_internet,time_limit_minutes,memory_mb,cpus,probe,source_target_id,next_due_at,skip_reason,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?)
    ON CONFLICT(site_id) DO UPDATE SET enabled=excluded.enabled,cadence=excluded.cadence,server_id=excluded.server_id,allow_live_server=excluded.allow_live_server,allow_internet=excluded.allow_internet,time_limit_minutes=excluded.time_limit_minutes,memory_mb=excluded.memory_mb,cpus=excluded.cpus,probe=excluded.probe,source_target_id=excluded.source_target_id,next_due_at=excluded.next_due_at,skip_reason=NULL,updated_at=excluded.updated_at,updated_by=excluded.updated_by`)
    .run(site.id, data.enabled ? 1 : 0, data.cadence, next.serverId, allowLiveServer ? 1 : 0, data.allowInternet ? 1 : 0, limits.timeLimitMinutes, limits.memoryMb, limits.cpus, probe, next.sourceTargetId, nextDueAt, iso(nowMs), actor);
  audit(actor, 'restore_test.settings', site.id, { changed, ...(changed.includes('allowLiveServer') ? { allowLiveServer } : {}), ...(changed.includes('allowInternet') ? { allowInternet: data.allowInternet } : {}) });
  return settingsView(settingsRow(site.id));
}
