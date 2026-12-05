import express from 'express';
import { z } from 'zod';
import { recentlyVerified, requireAdmin, requireRecentAuth, userRateLimit } from '../auth.js';
import { EVENTS, SOURCE_KINDS, DISK_USED_PERCENT, DISK_FREE_BYTES } from './events.js';
import { listRules, createRule, updateRule, deleteRule } from './store.js';
import { canManageAlerts, alertSettings, setAllowPrivateNetwork, setOperatorsManage, legacyChangedSinceImport, connectionLimits } from './connections.js';
import { providerList } from './providers/index.js';
import { listConnectionViews, createConnection, updateConnection, deleteConnection, testConnection, testValues, listNodes, createNode, updateNode, deleteNode, testNode, OPERATOR_TEST_FAILED } from './manage.js';
import { outboundLimits } from './outbound.js';
import { CERT_DAYS, certificateDays, setCertificateDays } from './certificates.js';
const settingsView = () => ({ ...alertSettings(), certificateDays: certificateDays() });

export const operatorPolicy = { failMs: outboundLimits.totalMs };
const uuid = z.uuid();
const wait = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
const role = req => req.user.role;
const context = req => ({ role: role(req), recent: recentlyVerified(req) });

const handle = fn => async (req, res, next) => {
  try { await fn(req, res); }
  catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message ?? 'The request is not valid.' });
    if (error.status) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.nodes ? { nodes: error.nodes } : {}), ...(error.field ? { field: error.field } : {}) });
    next(error);
  }
};
function gate(req, res, next) {
  if (canManageAlerts(req.user)) return next();
  return res.status(403).json({ error: 'Alerts are managed by an administrator.', code: 'ALERTS_ADMIN_REQUIRED' });
}
export const alertRateLimits = Object.freeze({ tests: 10, testWindowMs: 10 * 60_000, writes: 120, writeWindowMs: 10 * 60_000 });
const testLimit = userRateLimit('alert-test', alertRateLimits.tests, alertRateLimits.testWindowMs, 'Too many tests. Try again in a few minutes.');
const writeLimit = userRateLimit('alert-write', alertRateLimits.writes, alertRateLimits.writeWindowMs, 'Too many changes. Try again in a few minutes.');
const OVERDUE = Symbol('overdue');
const testing = fn => handle(async (req, res) => {
  const started = Date.now();
  try {
    if (req.user.role === 'admin') return res.json(await fn(req));
    const running = Promise.resolve().then(() => fn(req)); running.catch(() => {});
    let timer; const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(OVERDUE), operatorPolicy.failMs); });
    const result = await Promise.race([running, deadline]).finally(() => clearTimeout(timer));
    if (result === OVERDUE) throw Object.assign(new Error(OPERATOR_TEST_FAILED), { code: 'TEST_FAILED' });
    res.json(result);
  }
  catch (error) {
    if (req.user.role === 'admin' || error.code !== 'TEST_FAILED') throw error;
    await wait(operatorPolicy.failMs - (Date.now() - started));
    res.status(502).json({ error: OPERATOR_TEST_FAILED, code: 'TEST_FAILED' });
  }
});

export const connectionRoutes = express.Router();
connectionRoutes.use(gate);
connectionRoutes.get('/', handle((req, res) => res.json({ connections: listConnectionViews(role(req)), settings: settingsView(), legacyChanged: legacyChangedSinceImport(), limits: connectionLimits, role: role(req) })));
connectionRoutes.get('/providers', handle((_req, res) => res.json({ providers: providerList() })));
const settingsBody = z.object({ allowPrivateNetwork: z.boolean().optional(), operatorsManage: z.boolean().optional(), certificateDays: z.number().int().min(CERT_DAYS.min).max(CERT_DAYS.max).optional() }).strict().refine(body => Object.keys(body).length > 0, 'Choose a setting to change.');
connectionRoutes.put('/settings', requireAdmin, requireRecentAuth, writeLimit, handle((req, res) => {
  const body = settingsBody.parse(req.body);
  if (body.allowPrivateNetwork !== undefined) setAllowPrivateNetwork(body.allowPrivateNetwork, req.user.id, req.user.role);
  if (body.operatorsManage !== undefined) setOperatorsManage(body.operatorsManage, req.user.id, req.user.role);
  if (body.certificateDays !== undefined) setCertificateDays(body.certificateDays, req.user.id, req.user.role);
  res.json({ settings: settingsView() });
}));
connectionRoutes.post('/test', testLimit, testing(req => testValues(req.body, req.user.id, context(req))));
connectionRoutes.post('/', writeLimit, handle((req, res) => res.status(201).json(createConnection(req.body, req.user.id, context(req)))));
connectionRoutes.patch('/:id', writeLimit, handle((req, res) => res.json(updateConnection(uuid.parse(req.params.id), req.body, req.user.id, context(req)))));
connectionRoutes.delete('/:id', writeLimit, handle((req, res) => res.json(deleteConnection(uuid.parse(req.params.id), req.user.id, context(req)))));
connectionRoutes.post('/:id/test', testLimit, testing(req => testConnection(uuid.parse(req.params.id), req.user.id, context(req))));

export const alertRoutes = express.Router();
alertRoutes.use(gate);
alertRoutes.get('/', handle((req, res) => res.json({ nodes: listNodes(), rules: listRules(), connections: listConnectionViews(role(req)), providers: providerList(), events: EVENTS, sourceKinds: SOURCE_KINDS, diskLow: { usedPercent: DISK_USED_PERCENT, freeBytes: DISK_FREE_BYTES }, limits: connectionLimits, settings: settingsView(), role: role(req) })));
alertRoutes.get('/nodes', handle((_req, res) => res.json({ nodes: listNodes() })));
alertRoutes.post('/nodes', writeLimit, handle((req, res) => res.status(201).json(createNode(req.body, req.user.id, context(req)))));
alertRoutes.patch('/nodes/:id', writeLimit, handle((req, res) => res.json(updateNode(uuid.parse(req.params.id), req.body, req.user.id, context(req)))));
alertRoutes.delete('/nodes/:id', writeLimit, handle((req, res) => res.json(deleteNode(uuid.parse(req.params.id), req.user.id, context(req)))));
alertRoutes.post('/nodes/:id/test', testLimit, testing(req => testNode(uuid.parse(req.params.id), req.user.id, context(req))));

const withNode = body => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const { nodeId, ...rest } = body;
  return nodeId !== undefined && rest.channelId === undefined ? { ...rest, channelId: nodeId } : rest;
};
alertRoutes.get('/rules', handle((_req, res) => res.json({ rules: listRules() })));
alertRoutes.post('/rules', writeLimit, handle((req, res) => res.status(201).json(createRule(withNode(req.body), req.user.id, { role: role(req) }))));
alertRoutes.patch('/rules/:id', writeLimit, handle((req, res) => res.json(updateRule(uuid.parse(req.params.id), req.body, req.user.id, { role: role(req) }))));
alertRoutes.delete('/rules/:id', writeLimit, handle((req, res) => res.json(deleteRule(uuid.parse(req.params.id), req.user.id, { role: role(req) }))));
