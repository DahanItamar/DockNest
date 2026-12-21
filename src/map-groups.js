import express from 'express';
import { z } from 'zod';
import { db, audit, id, transaction } from './db.js';
import { requireAdmin, rateLimit } from './auth.js';
import { cleanLine, codePoints } from '../shared/plain-text.js';

export const MAX_GROUPS = 50, MAX_NAME = 60, MAX_MEMBERS = 500;
export const mapGroupRoutes = express.Router();
const fail = (status, message, code, extra = {}) => { throw Object.assign(new Error(message), { status, publicCode: code, extra }); };
const name = z.string().max(400).transform(cleanLine).refine(value => value && codePoints(value) <= MAX_NAME, `Use 1 to ${MAX_NAME} characters for the group name.`);
const siteIds = z.array(z.uuid()).max(MAX_MEMBERS).transform(list => [...new Set(list)]);
const stamp = z.string().min(1).max(40);
const createSchema = z.object({ name, siteIds: siteIds.refine(list => list.length > 0, 'Choose at least one app.'), keepExisting: z.boolean().optional() }).strict();
const patchSchema = z.object({ expectedUpdatedAt: stamp, name: name.optional(), siteIds: siteIds.optional() }).strict().refine(value => value.name !== undefined || value.siteIds !== undefined, 'Nothing to change.');
const deleteSchema = z.object({ expectedUpdatedAt: stamp }).strict();
const keyOf = value => value.toLowerCase();
const active = 'site_id NOT IN (SELECT site_id FROM site_archives)';

const view = row => ({ id: row.id, name: row.name, siteIds: db.prepare(`SELECT site_id FROM map_group_members WHERE group_id=? AND ${active} ORDER BY site_id`).all(row.id).map(member => member.site_id), updatedAt: row.updated_at });
export const listGroups = () => db.prepare('SELECT * FROM map_groups ORDER BY name_key,id').all().map(view).filter(group => group.siteIds.length);
export function groupFlags() {
  const rows = db.prepare(`SELECT g.id,g.name,m.site_id FROM map_groups g JOIN map_group_members m ON m.group_id=g.id WHERE m.${active}`).all();
  const sizes = new Map();
  for (const row of rows) sizes.set(row.id, (sizes.get(row.id) ?? 0) + 1);
  return new Map(rows.map(row => [row.site_id, { name: row.name, others: sizes.get(row.id) - 1 }]));
}
const existingSites = ids => {
  if (!ids.length) return;
  const known = new Set(db.prepare(`SELECT id FROM sites WHERE id IN (${ids.map(() => '?').join(',')}) AND id NOT IN (SELECT site_id FROM site_archives)`).all(...ids).map(row => row.id));
  if (ids.some(siteId => !known.has(siteId))) fail(400, 'One of the apps no longer exists. Reload and try again.', 'APP_GONE');
};
const guard = handler => (req, res, next) => {
  try { handler(req, res); } catch (error) {
    if (error.extra) return res.status(error.status).json({ error: error.message, code: error.publicCode, ...error.extra });
    next(error);
  }
};
const stale = row => fail(409, 'This group was changed by someone else. Reload to see the latest.', 'STALE', { group: view(row) });
const touch = (groupId, at) => db.prepare('UPDATE map_groups SET updated_at=? WHERE id=?').run(at, groupId);
const nextStamp = previous => { const now = new Date().toISOString(); return now > previous ? now : new Date(Date.parse(previous) + 1).toISOString(); };

function dropEmpty(actor, reason) {
  for (const row of db.prepare(`SELECT id,name FROM map_groups WHERE id NOT IN (SELECT group_id FROM map_group_members WHERE ${active})`).all()) {
    db.prepare('DELETE FROM map_groups WHERE id=?').run(row.id);
    audit(actor, 'map_group.removed', row.id, { name: row.name, reason });
  }
}
function place(actor, groupId, ids, at, keepExisting) {
  const moved = new Set();
  for (const siteId of ids) {
    const current = db.prepare('SELECT group_id FROM map_group_members WHERE site_id=?').get(siteId);
    if (current?.group_id === groupId) continue;
    if (current && keepExisting) continue;
    if (current) { db.prepare('DELETE FROM map_group_members WHERE site_id=?').run(siteId); moved.add(current.group_id); }
    db.prepare('INSERT INTO map_group_members(group_id,site_id) VALUES(?,?)').run(groupId, siteId);
  }
  for (const other of moved) touch(other, at);
}

mapGroupRoutes.get('/', (_req, res) => res.set('Cache-Control', 'no-store').json({ groups: listGroups(), max: MAX_GROUPS }));
mapGroupRoutes.use(requireAdmin, rateLimit('map-groups', 30, 60_000));
mapGroupRoutes.post('/', guard((req, res) => {
  const input = createSchema.parse(req.body), at = new Date().toISOString(), groupId = id();
  const group = transaction(() => {
    dropEmpty(req.user.id, 'no apps');
    if (db.prepare('SELECT COUNT(*) AS count FROM map_groups').get().count >= MAX_GROUPS) fail(409, `You can have up to ${MAX_GROUPS} groups.`, 'TOO_MANY');
    if (db.prepare('SELECT 1 FROM map_groups WHERE name_key=?').get(keyOf(input.name))) fail(409, 'A group with that name already exists.', 'NAME_TAKEN');
    existingSites(input.siteIds);
    db.prepare('INSERT INTO map_groups(id,name,name_key,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(groupId, input.name, keyOf(input.name), req.user.id, at, at);
    place(req.user.id, groupId, input.siteIds, at, input.keepExisting === true);
    dropEmpty(req.user.id, 'no apps');
    const row = db.prepare('SELECT * FROM map_groups WHERE id=?').get(groupId);
    if (!row) fail(409, 'All of those apps are already in other groups.', 'ALL_GROUPED');
    return view(row);
  });
  audit(req.user.id, 'map_group.created', groupId, { name: input.name, apps: group.siteIds.length });
  res.status(201).json({ group });
}));
mapGroupRoutes.patch('/:id', guard((req, res) => {
  const input = patchSchema.parse(req.body);
  const result = transaction(() => {
    dropEmpty(req.user.id, 'no apps');
    const row = db.prepare('SELECT * FROM map_groups WHERE id=?').get(req.params.id) || fail(404, 'Group not found.', 'NOT_FOUND');
    if (row.updated_at !== input.expectedUpdatedAt) stale(row);
    const at = nextStamp(row.updated_at), before = view(row);
    if (input.name !== undefined && input.name !== row.name) {
      const taken = db.prepare('SELECT id FROM map_groups WHERE name_key=?').get(keyOf(input.name));
      if (taken && taken.id !== row.id) fail(409, 'A group with that name already exists.', 'NAME_TAKEN');
      db.prepare('UPDATE map_groups SET name=?,name_key=? WHERE id=?').run(input.name, keyOf(input.name), row.id);
    }
    if (input.siteIds) {
      existingSites(input.siteIds);
      const wanted = new Set(input.siteIds);
      for (const siteId of before.siteIds) if (!wanted.has(siteId)) db.prepare('DELETE FROM map_group_members WHERE site_id=?').run(siteId);
      place(req.user.id, row.id, input.siteIds, at, false);
    }
    touch(row.id, at);
    dropEmpty(req.user.id, 'no apps');
    const now = db.prepare('SELECT * FROM map_groups WHERE id=?').get(row.id);
    return { before, row, group: now ? view(now) : null };
  });
  const { before, row, group } = result;
  if (!group) return res.json({ group: null, removed: true });
  if (group.name !== row.name) audit(req.user.id, 'map_group.renamed', row.id, { from: row.name, to: group.name });
  if (input.siteIds) audit(req.user.id, 'map_group.members', row.id, { name: group.name, added: group.siteIds.filter(siteId => !before.siteIds.includes(siteId)).length, removed: before.siteIds.filter(siteId => !group.siteIds.includes(siteId)).length, apps: group.siteIds.length });
  res.json({ group });
}));
mapGroupRoutes.delete('/:id', guard((req, res) => {
  const { expectedUpdatedAt } = deleteSchema.parse(req.query);
  const row = transaction(() => {
    const found = db.prepare('SELECT * FROM map_groups WHERE id=?').get(req.params.id) || fail(404, 'Group not found.', 'NOT_FOUND');
    if (found.updated_at !== expectedUpdatedAt) stale(found);
    const apps = view(found).siteIds.length;
    db.prepare('DELETE FROM map_groups WHERE id=?').run(found.id);
    return { ...found, apps };
  });
  audit(req.user.id, 'map_group.removed', row.id, { name: row.name, apps: row.apps });
  res.json({ removed: true });
}));
