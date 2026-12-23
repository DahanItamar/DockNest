import express from 'express';
import { z } from 'zod';
import { requireAdmin, rateLimit, userRateLimit } from '../auth.js';
import { saveSettings, startRun, stopRun } from './engine.js';
import { storageCheckView } from './views.js';

export const storageCheckRoutes = express.Router();
export const storageCheckLimit = Object.freeze({ runs: 6, windowMs: 60 * 60_000 });
const operators = (req, res, next) => (['admin', 'operator'].includes(req.user?.role) ? next() : res.status(403).json({ error: 'Operator access required.', code: 'FORBIDDEN' }));
const handle = fn => (req, res, next) => {
  try { fn(req, res); }
  catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message || 'The request is not valid.', code: 'INVALID' });
    if (error.status && error.status < 500) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    next(error);
  }
};

storageCheckRoutes.get('/storage-checks', operators, handle((req, res) => res.json(storageCheckView({ admin: req.user.role === 'admin' }))));
storageCheckRoutes.put('/storage-checks/settings', requireAdmin, rateLimit('storage-check-settings', 30, 60_000), handle((req, res) => res.json(saveSettings(req.body, req.user.id))));
storageCheckRoutes.post('/storage-checks/runs', operators, userRateLimit('storage-check-run', storageCheckLimit.runs, storageCheckLimit.windowMs, 'Too many storage checks started. Try again later.'), handle((req, res) => res.status(202).json(startRun('manual', req.user.id))));
storageCheckRoutes.post('/storage-checks/runs/:id/stop', operators, handle((req, res) => res.status(202).json(stopRun(z.uuid().parse(req.params.id), req.user.id))));
