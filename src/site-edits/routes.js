import express from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAdmin, requireRecentAuth, rateLimit } from '../auth.js';
import { LIMITS } from './state.js';
import { editView, reviewSiteEdit, reviewUndoSiteEdit, applySiteEdit, cancelSiteEdit, retrySiteEdit, restoreSiteEditBackup } from './engine.js';
import { detailOf, historyOf, historyQuery } from './views.js';

export const REVIEW_PATH = /^\/api\/sites\/[^/]+\/edit\/review\/?$/;
const reviewBody = express.json({ limit: '4mb' });

const uuid = z.uuid();
const absolute = z.string().min(2).max(4096).regex(/^\/[^\0\r\n]*$/);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const reviewSchema = z.object({
  files: z.array(z.object({ path: absolute, sha256: hex64, text: z.string().max(LIMITS.fileBytes) }).strict()).max(LIMITS.files).optional(),
  env: z.array(z.object({ file: z.union([absolute, z.literal('container')]), key: z.string().min(1).max(128), value: z.string().max(LIMITS.valueBytes).optional(), remove: z.literal(true).optional() }).strict().refine(entry => (entry.value === undefined) !== (entry.remove === undefined), 'Give a value or remove: true.')).max(LIMITS.envKeys).optional(),
  containerChanges: z.object({ image: z.string().min(1).max(512).regex(/^[^\s\0]+$/).optional(), ports: z.array(z.object({ host: z.number().int().min(1).max(65535), container: z.number().int().min(1).max(65535), protocol: z.enum(['tcp', 'udp']).optional(), hostIp: z.string().max(64).optional() }).strict()).max(50).optional() }).strict().optional(),
}).strict();
const applySchema = z.object({ token: z.string().min(1).max(128), timeLimitSeconds: z.number().int().min(LIMITS.timeLimit.min).max(LIMITS.timeLimit.max).optional() }).strict();

export const siteEditRoutes = express.Router();
const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
const send = (res, error) => res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.field ? { field: error.field } : {}) });
const handle = fn => async (req, res, next) => {
  try { await fn(req, res); }
  catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'The request is not valid.', code: 'INVALID' });
    if (error.status && error.status < 600) return send(res, error);
    console.error(`Safe Edit request failed: ${error?.code ?? error?.name}`);
    res.status(500).json({ error: 'The change could not be handled. Try again.', code: 'FAILED' });
  }
};
const bound = req => ({ userId: req.user.id, sessionHash: req.session.token_hash });
const siteId = req => uuid.parse(req.params.id);
const bytes = text => Buffer.byteLength(text, 'utf8');

siteEditRoutes.use(['/sites/:id/edit', '/sites/:id/edits', '/site-edits'], noStore);
siteEditRoutes.get('/sites/:id/edit', requireAdmin, requireRecentAuth, handle(async (req, res) => res.json(await editView(siteId(req)))));
siteEditRoutes.post('/sites/:id/edit/review', requireAdmin, requireRecentAuth, rateLimit('site-edit-review', 60, 10 * 60_000), reviewBody, handle(async (req, res) => {
  const id = siteId(req), body = reviewSchema.parse(req.body ?? {});
  if ((body.files ?? []).some(file => bytes(file.text) > LIMITS.fileBytes)) return res.status(422).json({ error: 'This file is larger than 256 KB.', code: 'FILE_TOO_LARGE', field: 'files' });
  res.json(await reviewSiteEdit(id, body, bound(req)));
}));
siteEditRoutes.post('/sites/:id/edit/apply', requireAdmin, requireRecentAuth, handle(async (req, res) => {
  const id = siteId(req), body = applySchema.parse(req.body ?? {});
  res.status(202).json(applySiteEdit(id, body, bound(req)));
}));
siteEditRoutes.get('/sites/:id/edits', handle(async (req, res) => {
  const id = siteId(req);
  if (!db.prepare('SELECT 1 FROM sites WHERE id=?').get(id)) return res.status(404).json({ error: 'App not found.', code: 'NOT_FOUND' });
  res.json(historyOf(id, historyQuery.parse(req.query)));
}));
siteEditRoutes.get('/site-edits/:id', handle(async (req, res) => {
  const detail = detailOf(uuid.parse(req.params.id), { admin: req.user.role === 'admin' });
  if (!detail) return res.status(404).json({ error: 'Safe Edit not found.', code: 'NOT_FOUND' });
  res.json(detail);
}));
const empty = req => z.object({}).strict().parse(req.body ?? {});
siteEditRoutes.post('/site-edits/:id/cancel', requireAdmin, requireRecentAuth, handle(async (req, res) => { empty(req); res.json(cancelSiteEdit(uuid.parse(req.params.id), req.user.id)); }));
siteEditRoutes.post('/site-edits/:id/undo/review', requireAdmin, requireRecentAuth, rateLimit('site-edit-review', 60, 10 * 60_000), handle(async (req, res) => { empty(req); res.json(await reviewUndoSiteEdit(uuid.parse(req.params.id), bound(req))); }));
siteEditRoutes.post('/site-edits/:id/retry', requireAdmin, requireRecentAuth, handle(async (req, res) => { empty(req); res.status(202).json(retrySiteEdit(uuid.parse(req.params.id), req.user.id)); }));
siteEditRoutes.post('/site-edits/:id/restore-backup', requireAdmin, requireRecentAuth, handle(async (req, res) => { empty(req); res.status(202).json(await restoreSiteEditBackup(uuid.parse(req.params.id), req.user.id)); }));
