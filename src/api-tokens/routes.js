import express from 'express';
import { z } from 'zod';
import { requireAdmin, requireRecentAuth, rateLimit } from '../auth.js';
import { ACTIONS, TOKEN_LIMITS, listTokens, createToken, revokeToken, removeToken } from './tokens.js';

const TOKEN_ID = /^[0-9a-f]{16}$/;
const nameSchema = z.string().transform(value => value.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim()).pipe(z.string().min(1, 'Give the token a name.').max(TOKEN_LIMITS.nameMax, `Use up to ${TOKEN_LIMITS.nameMax} characters for the name.`));
export const createSchema = z.object({
  name: z.string().max(200).pipe(nameSchema),
  apps: z.array(z.uuid()).min(1, 'Choose at least one app.').max(TOKEN_LIMITS.maxApps, `Choose up to ${TOKEN_LIMITS.maxApps} apps.`).refine(list => new Set(list).size === list.length, 'Each app can be chosen once.'),
  actions: z.array(z.enum(ACTIONS)).min(1, 'Choose at least one action.').max(ACTIONS.length).refine(list => new Set(list).size === list.length, 'Each action can be chosen once.'),
  expiresInDays: z.number({ error: 'Choose when this token expires.' }).int('Choose when this token expires.').min(TOKEN_LIMITS.minDays, 'Choose when this token expires.').max(TOKEN_LIMITS.maxDays, `A token can last up to ${TOKEN_LIMITS.maxDays} days.`),
}).strict();
const send = (res, error) => res.status(error.status).json({ error: error.message, code: error.code });
const handle = fn => (req, res, next) => {
  try { fn(req, res); }
  catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message || 'The request is not valid.', code: 'INVALID' });
    if (error.status && error.status < 500) return send(res, error);
    next(error);
  }
};
const tokenId = req => { const value = String(req.params.id); if (!TOKEN_ID.test(value)) throw Object.assign(new Error('This API token no longer exists.'), { status: 404, code: 'NOT_FOUND' }); return value; };

export const apiTokenRoutes = express.Router();
apiTokenRoutes.use(requireAdmin);
apiTokenRoutes.get('/', (_req, res) => res.json({ tokens: listTokens(), limits: TOKEN_LIMITS }));
apiTokenRoutes.post('/', requireRecentAuth, rateLimit('token-create', 10, 3_600_000), handle((req, res) => {
  const data = createSchema.parse(req.body);
  res.set('Cache-Control', 'no-store');
  res.status(201).json(createToken(data, req.user.id));
}));
apiTokenRoutes.post('/:id/revoke', handle((req, res) => res.json(revokeToken(tokenId(req), req.user.id))));
apiTokenRoutes.delete('/:id', handle((req, res) => res.json(removeToken(tokenId(req), req.user.id))));
