import { createHash } from 'node:crypto';
import { z } from 'zod';
import { db, id, audit, transaction } from '../db.js';
import { MAINTENANCE_THEMES, maintenanceLine } from '../../shared/maintenance-design.js';
import { CUSTOM_LIMITS, lookProblem, maintenanceLook } from '../../shared/maintenance-look.js';
import { cleanPage, pageField, storedPage } from './html.js';
import { fail, fieldErrors, leaveCustom, listDesigns, designFor, keepLogoADay, removeUnusedLogos, storedLogo, written } from './designs.js';

const MESSAGES = Object.freeze({
  gone: 'This design no longer exists.',
  picture: 'Add the picture again.',
  name: 'You already have a design with this name.',
  full: `You have ${CUSTOM_LIMITS.designs} designs. Delete one first.`,
  changed: 'This design was changed by someone else. Reload it, or save yours as a copy.',
});
const parts = {
  name: written(maintenanceLine, CUSTOM_LIMITS.name, 1),
  look: z.unknown().transform((value, context) => {
    const problem = lookProblem(value);
    if (!problem) return maintenanceLook(value);
    context.addIssue({ code: 'custom', message: 'Choose this again.', path: problem === 'look' ? [] : [problem] });
    return z.NEVER;
  }),
  picture: z.string(MESSAGES.picture).regex(/^[0-9a-f]{64}$/, MESSAGES.picture).nullable(),
};
const newSchema = z.object({ ...parts, kind: z.literal('blocks', 'Choose a kind of design.').default('blocks'), base: z.enum(MAINTENANCE_THEMES, 'Choose a design to start from.') }).strict();
const changeSchema = z.object({ ...parts, revision: z.int('Reload the page.').positive('Reload the page.') }).strict();
const revision = changeSchema.shape.revision, renameSchema = z.object({ name: parts.name, revision }).strict();
const newHtmlSchema = z.object({ name: parts.name, base: newSchema.shape.base, page: pageField }).strict(), htmlChangeSchema = z.object({ name: parts.name, page: pageField, revision }).strict();
function parseFields(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) throw fieldErrors(result.error);
  return result.data;
}
function parse(schema, input) {
  const data = parseFields(schema, input);
  if ((data.look.background.type === 'picture') !== (data.picture !== null)) throw fail(400, MESSAGES.picture, { picture: MESSAGES.picture });
  return data;
}
export const parseNewCustom = input => parse(newSchema, input);
export const parseCustomChange = (customId, input) => (requireRow(customId).kind === 'html' ? parseFields(renameSchema, input) : parse(changeSchema, input));
export const parseNewHtml = input => parseFields(newHtmlSchema, input);
export const parseHtmlChange = input => parseFields(htmlChangeSchema, input);
export const checkHtml = input => { const { page, removed, placeholders } = cleanPage(input); return { page, removed, placeholders }; };

const rowOf = customId => db.prepare('SELECT * FROM maintenance_custom WHERE id=?').get(customId);
const requireRow = customId => rowOf(customId) ?? (() => { throw fail(404, MESSAGES.gone); })();
function lookOf(row) {
  let look = null;
  try { look = maintenanceLook(JSON.parse(row.look)); } catch { look = null; }
  if (!look) console.error('MAINTENANCE_CUSTOM_UNREADABLE');
  return look;
}
function pageOf(row) {
  const page = storedPage(row.look);
  if (!page) console.error('MAINTENANCE_CUSTOM_UNREADABLE');
  return page;
}
export function customPage(customId) {
  if (!customId) return null;
  const row = rowOf(customId);
  if (!row) { console.error('MAINTENANCE_CUSTOM_MISSING'); return null; }
  if (row.kind === 'html') { const html = pageOf(row); return html && { html }; }
  const look = lookOf(row);
  return look && { look, picture: row.picture_sha256 };
}
const shown = row => ({ id: row.id, name: row.name, kind: row.kind, base: row.base, look: row.kind === 'html' ? null : lookOf(row), picture: row.picture_sha256, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at });
function uses() {
  const { shared, own, apps } = listDesigns();
  const scopes = [{ scope: 'shared', id: null, custom: shared.custom }, ...own.map(item => ({ scope: item.scope, id: item.id, custom: item.design.custom }))];
  const shownBy = apps.map(app => ({ id: app.id, custom: designFor(app.id).design.custom }));
  return customId => ({
    scopes: scopes.filter(item => item.custom === customId).map(({ scope, id: target }) => ({ scope, id: target })),
    apps: shownBy.filter(app => app.custom === customId).map(app => app.id),
  });
}
export function listCustom() {
  const usedBy = uses();
  return { designs: db.prepare('SELECT * FROM maintenance_custom ORDER BY created_at,id').all().map(row => ({ ...shown(row), usedBy: usedBy(row.id) })), limit: CUSTOM_LIMITS.designs };
}
export const getCustom = customId => { const row = requireRow(customId); return { ...shown(row), ...(row.kind === 'html' ? { page: pageOf(row) } : {}), usedBy: uses()(customId) }; };

function requireSavable({ name, picture }, customId = '') {
  if (picture && !storedLogo(picture)) throw fail(400, MESSAGES.picture, { picture: MESSAGES.picture });
  if (db.prepare('SELECT 1 FROM maintenance_custom WHERE name=? AND id<>?').get(name, customId)) throw fail(409, MESSAGES.name, { name: MESSAGES.name });
}
export function addCustom({ name, kind, base, look, picture }, actor, facts = {}) {
  return transaction(() => {
    if (db.prepare('SELECT COUNT(*) AS n FROM maintenance_custom').get().n >= CUSTOM_LIMITS.designs) throw fail(409, MESSAGES.full);
    requireSavable({ name, picture });
    const customId = id(), at = new Date().toISOString();
    db.prepare('INSERT INTO maintenance_custom(id,name,kind,base,look,picture_sha256,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(customId, name, kind, base, JSON.stringify(look), picture, at, at);
    audit(actor, 'maintenance.custom_added', customId, { kind, base, ...facts });
    return getCustom(customId);
  });
}
export function changeCustom(customId, { name, look, picture = null, revision }, actor, facts = {}) {
  return transaction(() => {
    const before = requireRow(customId);
    if (before.revision !== revision) throw Object.assign(fail(409, MESSAGES.changed), { publicCode: 'DESIGN_CHANGED' });
    requireSavable({ name, picture }, customId);
    const after = { name, look: look ? JSON.stringify(look) : before.look, picture_sha256: picture };
    db.prepare('UPDATE maintenance_custom SET name=?,look=?,picture_sha256=?,revision=revision+1,updated_at=? WHERE id=?').run(name, after.look, picture, new Date().toISOString(), customId);
    if (before.picture_sha256 !== picture) keepLogoADay(before.picture_sha256);
    audit(actor, 'maintenance.custom_changed', customId, { fields: Object.keys(after).filter(field => before[field] !== after[field]).map(field => (field === 'picture_sha256' ? 'picture' : field)), ...facts });
    removeUnusedLogos();
    return getCustom(customId);
  });
}
const htmlFacts = ({ page, removed }) => { const text = JSON.stringify(page); return { size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'), removed }; };
export const addHtml = ({ name, base, page }, actor) => ({ design: addCustom({ name, kind: 'html', base, look: page.page, picture: null }, actor, htmlFacts(page)), removed: page.removed });
export function changeHtml(customId, { name, page, revision }, actor) {
  if (requireRow(customId).kind !== 'html') throw fail(404, MESSAGES.gone);
  return { design: changeCustom(customId, { name, look: page.page, revision }, actor, htmlFacts(page)), removed: page.removed };
}
export function removeCustom(customId, actor) {
  return transaction(() => {
    const row = requireRow(customId), scopes = leaveCustom(customId, row.base);
    keepLogoADay(row.picture_sha256);
    db.prepare('DELETE FROM maintenance_custom WHERE id=?').run(customId);
    audit(actor, 'maintenance.custom_removed', customId, { scopes });
    removeUnusedLogos();
    return { removed: true, scopes };
  });
}
