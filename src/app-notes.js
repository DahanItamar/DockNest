import express from 'express';
import { z } from 'zod';
import { db, audit, transaction } from './db.js';
import { requireAdmin, rateLimit } from './auth.js';
import { backupDefaults } from './backup-defaults.js';
import { cleanBlock, codePoints } from '../shared/plain-text.js';

export const MAX_NOTE = 4000;
export const appNoteRoutes = express.Router();
const fail = (status, message, code, extra) => { throw Object.assign(new Error(message), { status, publicCode: code, extra }); };
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function today(now = new Date(), zone = backupDefaults(db).full.timezone) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); } catch { return now.toISOString().slice(0, 10); }
}
const latestReview = day => { const date = new Date(`${day}T00:00:00Z`); date.setUTCFullYear(date.getUTCFullYear() + 5); return date.toISOString().slice(0, 10); };
const isReal = day => DAY.test(day) && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;
const dueOn = (reviewBy, day) => Boolean(reviewBy) && reviewBy < day;

const body = z.string().max(20000).transform(cleanBlock);
const schema = z.object({ text: body, reviewBy: z.string().max(10).nullable(), expectedUpdatedAt: z.string().min(1).max(40).nullable() }).strict();

function noteOf(siteId, day = today()) {
  const row = db.prepare('SELECT body,review_by,updated_at FROM app_notes WHERE site_id=?').get(siteId);
  return row ? { text: row.body, reviewBy: row.review_by, reviewDue: dueOn(row.review_by, day), updatedAt: row.updated_at } : { text: '', reviewBy: null, reviewDue: false, updatedAt: null };
}
export function noteFlags(day = today()) {
  return new Map(db.prepare('SELECT site_id,review_by FROM app_notes').all().map(row => [row.site_id, { hasNote: true, reviewDue: dueOn(row.review_by, day) }]));
}
export const notesByApp = (day = today()) => new Map(db.prepare('SELECT site_id,body,review_by FROM app_notes').all().map(row => [row.site_id, { text: row.body, reviewBy: row.review_by, reviewDue: dueOn(row.review_by, day) }]));

const activeSite = siteId => db.prepare('SELECT id FROM sites WHERE id=? AND id NOT IN (SELECT site_id FROM site_archives)').get(siteId) || fail(404, 'App not found.', 'NOT_FOUND');
const mayRead = (req, res, next) => (['admin', 'operator'].includes(req.user?.role) ? next() : res.status(403).json({ error: 'You do not have access to notes.', code: 'FORBIDDEN' }));

appNoteRoutes.get('/sites/:id/note', mayRead, (req, res) => {
  const site = activeSite(req.params.id), day = today();
  res.set('Cache-Control', 'no-store').json({ note: noteOf(site.id, day), max: MAX_NOTE, today: day, latest: latestReview(day) });
});
appNoteRoutes.put('/sites/:id/note', requireAdmin, rateLimit('app-notes', 30, 10 * 60_000), (req, res) => {
  const input = schema.parse(req.body), site = activeSite(req.params.id), day = today(), stored = db.prepare('SELECT review_by FROM app_notes WHERE site_id=?').get(site.id)?.review_by ?? null;
  if (codePoints(input.text) > MAX_NOTE) fail(400, `Keep the note under ${MAX_NOTE.toLocaleString('en-US')} characters.`, 'TOO_LONG');
  if (PRIVATE_KEY.test(input.text)) fail(400, 'This looks like a private key. Keys do not belong in notes. Use the sealed login note or your password manager.', 'LOOKS_LIKE_KEY');
  if (input.reviewBy !== null) {
    if (!isReal(input.reviewBy)) fail(400, 'Choose a real review date.', 'BAD_DATE');
    if (input.reviewBy < day && input.reviewBy !== stored) fail(400, 'Choose a review date from today on.', 'DATE_PAST');
    if (input.reviewBy > latestReview(day)) fail(400, 'Choose a review date within 5 years.', 'DATE_FAR');
    if (!input.text) fail(400, 'Write the note before choosing a review date.', 'DATE_WITHOUT_NOTE');
  }
  const at = new Date().toISOString(), cleared = !input.text;
  transaction(() => {
    const current = db.prepare('SELECT updated_at FROM app_notes WHERE site_id=?').get(site.id);
    if ((current?.updated_at ?? null) !== input.expectedUpdatedAt) fail(409, 'This note was changed by someone else. Reload to see the latest.', 'STALE');
    if (cleared) db.prepare('DELETE FROM app_notes WHERE site_id=?').run(site.id);
    else db.prepare('INSERT INTO app_notes(site_id,body,review_by,updated_at,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(site_id) DO UPDATE SET body=excluded.body,review_by=excluded.review_by,updated_at=excluded.updated_at,updated_by=excluded.updated_by').run(site.id, input.text, input.reviewBy, at, req.user.id);
    audit(req.user.id, 'site.note_changed', site.id, { chars: codePoints(input.text), reviewBy: input.reviewBy, cleared });
  });
  res.set('Cache-Control', 'no-store').json({ note: noteOf(site.id, day), max: MAX_NOTE, today: day, latest: latestReview(day) });
});
