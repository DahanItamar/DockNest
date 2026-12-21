import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireRecentAuth, recentlyVerified, rateLimit } from '../auth.js';
import { db, audit } from '../db.js';
import { saveLoginNote, MAX_NOTE } from './login-notes.js';
import { loadInventory } from './inventory.js';
import { buildGuide, INCLUDE_DEFAULTS } from './guide.js';
import { VERSION, guidePdf } from './render.js';
import { runbookStatus, saveNotes, markMade, inventoryParts } from './state.js';

export const MAX_APPS = 200;
const flag = name => z.boolean().default(INCLUDE_DEFAULTS[name]);
const pdfSchema = z.object({
  apps: z.array(z.uuid()).min(1, 'Choose at least one app.').max(MAX_APPS, `Choose at most ${MAX_APPS} apps.`),
  include: z.object(Object.fromEntries(Object.keys(INCLUDE_DEFAULTS).map(name => [name, flag(name)]))).strict().prefault({}),
}).strict();
const loginNoteSchema = z.object({ note: z.string().max(MAX_NOTE, 'Keep the note under 4,000 characters.') }).strict();
const notesSchema = z.object({ notes: z.string().max(4000, 'Keep the note under 4,000 characters.') }).strict();
const failed = () => Object.assign(new Error('The PDF could not be created. Nothing was saved. Try again.'), { status: 500 });
const GUIDE_FAILED = 'DockNest could not put the Recovery Guide together. Nothing was changed. Try again, and if it keeps failing, check the DockNest log.';
function pageGuide(inventory) {
  try { return buildGuide(inventory, { version: VERSION }); } catch (error) { console.error(`Recovery Guide could not be built (${error?.code ?? error?.name})`); throw Object.assign(new Error(GUIDE_FAILED), { status: 500 }); }
}

export const runbookRoutes = Router();
runbookRoutes.use(requireAdmin);
runbookRoutes.get('/', async (_req, res) => res.json({ ...(await runbookStatus()), guide: pageGuide(await loadInventory()) }));
runbookRoutes.post('/notes', rateLimit('runbook-notes', 30), (req, res) => { saveNotes(notesSchema.parse(req.body).notes, req.user.id); res.json({ saved: true }); });
runbookRoutes.post('/apps/:id/login-note', requireRecentAuth, rateLimit('runbook-login-note', 30), (req, res) => {
  const { note } = loginNoteSchema.parse(req.body);
  if (!db.prepare('SELECT 1 FROM sites WHERE id=? AND id NOT IN (SELECT site_id FROM site_archives)').get(req.params.id)) return res.status(404).json({ error: 'App not found.' });
  res.json(saveLoginNote(req.params.id, note, req.user.id));
});
runbookRoutes.post('/pdf', rateLimit('runbook-pdf', 20), async (req, res) => {
  const { apps, include } = pdfSchema.parse(req.body);
  if (include.logins && !recentlyVerified(req)) return res.status(403).json({ error: 'Verify your own authenticator or recovery code before this change.', code: 'REAUTH_REQUIRED' });
  const inventory = await loadInventory({ logins: include.logins }), known = new Set(inventory.apps.map(app => app.id));
  if (apps.some(appId => !known.has(appId))) return res.status(400).json({ error: 'One of the chosen apps no longer exists. Reload and choose again.' });
  const madeAt = new Date().toISOString();
  let pdf;
  try { pdf = guidePdf(inventory, { appIds: apps, include, madeAt }); } catch (error) { if (error.status === 413) throw error; console.error(`Recovery Guide PDF could not be built (${error?.code ?? error?.name})`); throw failed(); }
  markMade(inventoryParts(inventory), req.user.id, madeAt);
  audit(req.user.id, 'runbook.pdf', null, { apps: [...new Set(apps)].sort(), include });
  res.set('Cache-Control', 'no-store').attachment('recovery-guide.pdf').type('application/pdf').send(pdf);
});
