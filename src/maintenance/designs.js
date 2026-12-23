import { z } from 'zod';
import { db, id, audit, transaction } from '../db.js';
import { CUSTOM_ID, MAINTENANCE_CHOICES, MAINTENANCE_LIMITS, maintenanceBlock, maintenanceDesign, maintenanceEmail, maintenanceLine, maintenancePhone, maintenanceStatusUrl, storedMaintenance } from '../../shared/maintenance-design.js';
import { cleanLogo, cleanPicture } from './logo.js';

export const LOGO_STORAGE_BYTES = 5 * 1024 * 1024;
export const LOGO_KEEP_MS = 24 * 3_600_000;
export const fail = (status, message, fields) => Object.assign(new Error(message), { status, ...(fields ? { fields } : {}) });
const choice = (field, sentence) => z.enum(MAINTENANCE_CHOICES[field], sentence);
export const written = (clean, max, min = 0) => {
  const sentence = `Use ${min ? min + ' to' : 'at most'} ${max} characters.`;
  return z.string(sentence).max(max * 4, sentence).transform(clean).refine(text => text.length >= min && text.length <= max, sentence);
};
const contact = (read, sentence) => z.string(sentence).max(1000, sentence).transform((value, context) => {
  const result = read(value);
  if (result !== null) return result;
  context.addIssue({ code: 'custom', message: sentence });
  return z.NEVER;
});
const designSchema = z.object({
  title: written(maintenanceLine, MAINTENANCE_LIMITS.title, 1),
  message: written(maintenanceBlock, MAINTENANCE_LIMITS.message, 1).refine(text => text.split('\n').length <= MAINTENANCE_LIMITS.lines, `Use at most ${MAINTENANCE_LIMITS.lines} lines.`),
  color: z.string('Choose a color.').regex(/^#[0-9a-fA-F]{6}$/, 'Choose a color.').transform(color => color.toUpperCase()),
  template: choice('template', 'Choose a theme.'), custom: z.string('Choose a design again.').regex(CUSTOM_ID, 'Choose a design again.').nullable(), mode: choice('mode', 'Choose Light, Dark or Match device.'), typeScale: choice('typeScale', 'Choose a heading style.'), language: choice('language', 'Choose a language.'),
  businessName: written(maintenanceLine, MAINTENANCE_LIMITS.businessName),
  logo: z.string('Add the logo again.').regex(/^[0-9a-f]{64}$/, 'Add the logo again.').nullable(), logoPlate: choice('logoPlate', 'Choose a background for the logo.'),
  email: contact(maintenanceEmail, 'Enter an email address, like info@example.com.'),
  phone: contact(maintenancePhone, 'Enter a phone number with 3 to 15 digits.'),
  statusUrl: contact(maintenanceStatusUrl, 'Enter a public address that starts with https://.'),
}).strict();
export function fieldErrors(error) {
  const fields = {};
  for (const issue of error.issues) if (issue.path.length) fields[issue.path.at(-1)] ??= issue.message;
  return fail(400, Object.values(fields)[0] ?? 'Send one complete design.', fields);
}
export function parseDesign(input) {
  const result = designSchema.safeParse(input);
  if (result.success) return maintenanceDesign(result.data);
  throw fieldErrors(result.error);
}

function storedShared() {
  const row = db.prepare("SELECT value FROM settings WHERE key='maintenance'").get();
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { console.error('MAINTENANCE_SHARED_DESIGN_UNREADABLE'); return null; }
}
export const sharedDesign = () => maintenanceDesign(storedShared());
function readRow(row) {
  try { return maintenanceDesign(designSchema.parse({ ...JSON.parse(row.design), logo: row.logo_sha256 })); }
  catch { console.error('MAINTENANCE_DESIGN_UNREADABLE'); return null; }
}
const own = (column, target) => { const row = db.prepare(`SELECT * FROM maintenance_designs WHERE ${column}=?`).get(target); return row ? readRow(row) : null; };

export function designFor(siteId) {
  const appDesign = own('site_id', siteId);
  if (appDesign) return { design: appDesign, source: 'app', clientId: null, clientsDiffer: false };
  const shared = sharedDesign();
  const clients = db.prepare('SELECT client_id FROM client_apps WHERE site_id=? ORDER BY client_id').all(siteId).map(row => ({ clientId: row.client_id, design: own('client_id', row.client_id) }));
  const wanted = new Set(clients.map(client => JSON.stringify(client.design ?? shared)));
  const chosen = wanted.size === 1 ? clients.find(client => client.design) : null;
  if (chosen) return { design: chosen.design, source: 'client', clientId: chosen.clientId, clientsDiffer: false };
  return { design: shared, source: 'shared', clientId: null, clientsDiffer: wanted.size > 1 };
}

const COLUMNS = Object.freeze({ client: 'client_id', app: 'site_id' });
const ACTIVE_APP = 'SELECT config FROM sites WHERE id=? AND id NOT IN (SELECT site_id FROM site_archives)';
function requireTarget({ scope, target }) {
  if (scope === 'shared') return;
  if (scope === 'client') { if (!db.prepare('SELECT 1 FROM clients WHERE id=?').get(target)) throw fail(404, 'Client not found.'); return; }
  const app = db.prepare(ACTIVE_APP).get(target);
  if (!app) throw fail(404, 'App not found.');
  if (JSON.parse(app.config).kind === 'static') throw fail(400, 'Static sites have no maintenance page.');
}
const writeShared = design => db.prepare("INSERT INTO settings VALUES ('maintenance',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(storedMaintenance(design)));
export const keepLogoADay = logo => db.prepare('UPDATE maintenance_logos SET created_at=? WHERE sha256=?').run(new Date().toISOString(), logo ?? null);
const changedFields = (before, after) => Object.keys(after).filter(field => before?.[field] !== after[field]);
function onItsBase(design) {
  if (!design.custom) return design;
  const custom = db.prepare('SELECT base FROM maintenance_custom WHERE id=?').get(design.custom);
  if (!custom) throw fail(400, 'Choose a design again.', { custom: 'Choose a design again.' });
  return { ...design, template: custom.base };
}
export function saveDesign({ scope, target = null }, wanted, actor) {
  return transaction(() => {
    requireTarget({ scope, target });
    const design = onItsBase(wanted);
    if (design.logo && !db.prepare('SELECT 1 FROM maintenance_logos WHERE sha256=?').get(design.logo)) throw fail(400, 'Add the logo again.', { logo: 'Add the logo again.' });
    const before = scope === 'shared' ? sharedDesign() : own(COLUMNS[scope], target);
    if (scope === 'shared') writeShared(design);
    else {
      const { logo, ...rest } = design, column = COLUMNS[scope];
      db.prepare(`INSERT INTO maintenance_designs(id,${column},design,logo_sha256,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(${column}) DO UPDATE SET design=excluded.design,logo_sha256=excluded.logo_sha256,updated_at=excluded.updated_at`).run(id(), target, JSON.stringify(rest), logo, new Date().toISOString());
    }
    if (before?.logo !== design.logo) keepLogoADay(before?.logo);
    audit(actor, 'maintenance.design', target, { scope, fields: changedFields(before, design) });
    removeUnusedLogos();
    return design;
  });
}
export function saveLegacyDesign(input, actor) {
  const current = sharedDesign(), shown = storedMaintenance(current), sent = maintenanceDesign(input), sameLayout = input.layout === shown.layout;
  return saveDesign({ scope: 'shared' }, {
    ...current, title: sent.title, message: sent.message, color: sent.color,
    template: sameLayout ? current.template : sent.template, custom: sameLayout ? current.custom : null,
    typeScale: input.typeScale === shown.typeScale ? current.typeScale : sent.typeScale,
  }, actor);
}
export function leaveCustom(customId, template) {
  const shared = sharedDesign(), used = shared.custom === customId;
  if (used) writeShared({ ...shared, custom: null, template });
  return Number(used) + Number(db.prepare("UPDATE maintenance_designs SET design=json_set(design,'$.custom',NULL,'$.template',?),updated_at=? WHERE CASE WHEN json_valid(design) THEN design->>'$.custom' END=?").run(template, new Date().toISOString(), customId).changes);
}
export function removeDesign({ scope, target }, actor) {
  return transaction(() => {
    requireTarget({ scope, target });
    keepLogoADay(own(COLUMNS[scope], target)?.logo);
    if (!db.prepare(`DELETE FROM maintenance_designs WHERE ${COLUMNS[scope]}=?`).run(target).changes) throw fail(404, 'This has no design of its own.');
    audit(actor, 'maintenance.design_removed', target, { scope });
    removeUnusedLogos();
  });
}
export function listDesigns() {
  const rows = db.prepare('SELECT * FROM maintenance_designs WHERE client_id IS NOT NULL OR site_id NOT IN (SELECT site_id FROM site_archives) ORDER BY updated_at,id').all();
  const apps = db.prepare('SELECT id,config FROM sites WHERE id NOT IN (SELECT site_id FROM site_archives) ORDER BY created_at,id').all().filter(site => JSON.parse(site.config).kind !== 'static');
  return {
    shared: sharedDesign(),
    own: rows.map(row => ({ scope: row.client_id ? 'client' : 'app', id: row.client_id ?? row.site_id, design: readRow(row), updatedAt: row.updated_at })).filter(item => item.design),
    apps: apps.map(({ id: siteId }) => { const { source, clientId, clientsDiffer } = designFor(siteId); return { id: siteId, source, clientId, clientsDiffer }; }),
  };
}

export function removeUnusedLogos(now = Date.now()) {
  db.prepare('DELETE FROM maintenance_designs WHERE site_id IN (SELECT site_id FROM site_archives)').run();
  db.prepare('DELETE FROM maintenance_logos WHERE created_at<? AND sha256 IS NOT ? AND sha256 NOT IN (SELECT logo_sha256 FROM maintenance_designs WHERE logo_sha256 IS NOT NULL UNION SELECT picture_sha256 FROM maintenance_custom WHERE picture_sha256 IS NOT NULL)').run(new Date(now - LOGO_KEEP_MS).toISOString(), sharedDesign().logo);
}
function keepPicture(logo, { action, full }, actor, now) {
  const at = new Date(now).toISOString();
  return transaction(() => {
    removeUnusedLogos(now);
    const known = db.prepare('UPDATE maintenance_logos SET created_at=? WHERE sha256=?').run(at, logo.sha256).changes;
    if (!known) {
      const used = db.prepare('SELECT COALESCE(SUM(length(bytes)),0) AS total FROM maintenance_logos').get().total;
      if (used + logo.bytes.length > LOGO_STORAGE_BYTES) throw fail(409, full);
      db.prepare('INSERT INTO maintenance_logos(sha256,type,width,height,bytes,created_at) VALUES(?,?,?,?,?,?)').run(logo.sha256, logo.type, logo.width, logo.height, logo.bytes, at);
      audit(actor, action, null, { type: logo.type, size: logo.bytes.length });
    }
    return { type: logo.type, width: logo.width, height: logo.height, size: logo.bytes.length };
  });
}
export function addLogo(input, actor, now = Date.now()) {
  const logo = cleanLogo(input);
  return { logo: logo.sha256, ...keepPicture(logo, { action: 'maintenance.logo_added', full: 'Logo storage is full (5 MB). Use smaller logos or remove one.' }, actor, now) };
}
export function addPicture(input, actor, now = Date.now()) {
  const picture = cleanPicture(input);
  return { picture: picture.sha256, ...keepPicture(picture, { action: 'maintenance.picture_added', full: 'Picture storage is full (5 MB). Use smaller pictures or delete a design.' }, actor, now) };
}
export const storedLogo = sha256 => db.prepare('SELECT type,bytes FROM maintenance_logos WHERE sha256=?').get(sha256) ?? null;
