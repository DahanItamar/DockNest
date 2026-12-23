import express from 'express';
import { z } from 'zod';
import { userRateLimit } from '../auth.js';
import { serverImpact, storageImpact } from './report.js';

export const impactRoutes = express.Router();
export const impactLimit = Object.freeze({ checks: 20, windowMs: 60_000 });
const fail = (res, status, error, code) => res.status(status).json({ error, code });
const operators = (req, res, next) => (['admin', 'operator'].includes(req.user?.role) ? next() : fail(res, 403, 'Operator access required.', 'FORBIDDEN'));
const checkLimit = userRateLimit('impact', impactLimit.checks, impactLimit.windowMs, 'Too many checks. Try again in a minute.');
const query = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('server'), id: z.uuid() }).strict(),
  z.object({ kind: z.literal('storage'), id: z.union([z.uuid(), z.literal('env')]) }).strict(),
]);

const KIT_RISKS = new Set(['kit_unchecked', 'kit_sign_in', 'kit_away']);
function forOperator(row) {
  const risks = row.risks.filter(risk => !KIT_RISKS.has(risk.code));
  return { ...row, reason: row.reason === 'kit' ? 'kit_admin' : row.reason, why: row.why && row.why !== 'scan' ? 'admin' : row.why, risks: risks.length < row.risks.length ? [...risks, { code: 'kit_admin' }] : risks };
}
const operatorView = view => ({ ...view, dockNest: null, dockNestWhy: null, kit: null, apps: view.apps.map(forOperator), others: view.others.map(forOperator) });

impactRoutes.get('/impact', operators, checkLimit, async (req, res) => {
  const parsed = query.safeParse(req.query);
  if (!parsed.success) return fail(res, 400, 'Choose a server or a storage destination.', 'INVALID');
  const { kind, id } = parsed.data, admin = req.user.role === 'admin';
  if (kind === 'storage' && !admin) return fail(res, 403, 'Administrator access required.', 'ADMIN_REQUIRED');
  let view;
  try { view = await (kind === 'server' ? serverImpact(id) : storageImpact(id)); }
  catch (error) { console.error(`The check of what depends on a ${kind} failed: ${error.code ?? error.name}`); return fail(res, 500, 'This could not be checked.', 'CHECK_FAILED'); }
  if (!view) return fail(res, 404, 'This was removed.', 'NOT_FOUND');
  res.json(admin ? view : operatorView(view));
});
