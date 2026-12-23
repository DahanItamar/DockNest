import express from 'express';
import { z } from 'zod';
import { userRateLimit } from '../auth.js';
import { MAINTENANCE_LIMITS, normalizeMaintenance } from '../../shared/maintenance-design.js';
import { LOGO_LIMITS, LOGO_MESSAGES } from './logo.js';
import { addLogo, listDesigns, parseDesign, removeDesign, saveDesign, saveLegacyDesign, storedLogo } from './designs.js';

export const LOGO_UPLOAD_PATH = /^\/api\/maintenance\/logos\/?$/i;
export const maintenanceRoutes = express.Router();
const SLOW_DOWN = 'Too many changes in a short time. Wait a minute and try again.';
const designLimit = userRateLimit('maintenance-design', 60, 60_000, SLOW_DOWN), logoLimit = userRateLimit('maintenance-logo', 20, 60_000, SLOW_DOWN);
const LOGO_NAMES = Object.freeze({ 'image/png': 'logo.png', 'image/jpeg': 'logo.jpg', 'image/webp': 'logo.webp' });
const legacySchema = z.object({
  title: z.string().min(1).max(MAINTENANCE_LIMITS.title), message: z.string().min(1).max(MAINTENANCE_LIMITS.message), color: z.string().regex(/^#[a-fA-F0-9]{6}$/),
  layout: z.enum(['studio', 'editorial', 'compact']).default('studio'), theme: z.literal('light').default('light'), typeScale: z.enum(['balanced', 'bold']).default('balanced'),
});
const guard = handler => (req, res, next) => {
  try { handler(req, res); } catch (error) {
    if (error.fields) return res.status(error.status).json({ error: error.message, fields: error.fields });
    next(error);
  }
};

maintenanceRoutes.patch('/', guard((req, res) => res.json(normalizeMaintenance(saveLegacyDesign(legacySchema.parse(req.body), req.user.id)))));
maintenanceRoutes.get('/designs', (_req, res) => res.json(listDesigns()));
maintenanceRoutes.put('/designs/shared', designLimit, guard((req, res) => res.json({ design: saveDesign({ scope: 'shared' }, parseDesign(req.body), req.user.id) })));
for (const scope of ['client', 'app']) {
  maintenanceRoutes.put(`/designs/${scope}/:id`, designLimit, guard((req, res) => res.json({ design: saveDesign({ scope, target: req.params.id }, parseDesign(req.body), req.user.id) })));
  maintenanceRoutes.delete(`/designs/${scope}/:id`, designLimit, guard((req, res) => { removeDesign({ scope, target: req.params.id }, req.user.id); res.json({ removed: true }); }));
}

const readLogo = express.raw({ type: () => true, limit: LOGO_LIMITS.bytes, inflate: false });
maintenanceRoutes.post('/logos', logoLimit, (req, res, next) => readLogo(req, res, error => {
  if (!error) return next();
  if (error.type === 'entity.too.large') return res.status(413).json({ error: LOGO_MESSAGES.bytes });
  res.status(400).json({ error: LOGO_MESSAGES.type });
}), guard((req, res) => {
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: LOGO_MESSAGES.type });
  res.status(201).json(addLogo(req.body, req.user.id));
}));
maintenanceRoutes.get('/logos/:sha256', (req, res) => {
  const logo = /^[0-9a-f]{64}$/.test(req.params.sha256) ? storedLogo(req.params.sha256) : null;
  if (!logo) return res.status(404).json({ error: 'Logo not found.' });
  res.set({ 'Content-Type': logo.type, 'Content-Disposition': `inline; filename="${LOGO_NAMES[logo.type]}"`, 'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
  res.end(logo.bytes);
});
