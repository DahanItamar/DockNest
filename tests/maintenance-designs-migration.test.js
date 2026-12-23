import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor } from '../src/migrations.js';

const quiet = () => {}, at = '2026-12-23T00:00:00.000Z', sha = 'a'.repeat(64);
const ours = migrations.find(migration => migration.name === 'maintenance-designs'), upTo = version => migrations.filter(migration => migration.version <= version), older = upTo(ours.version - 1), only = upTo(ours.version);
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));
async function withDatabase(work) {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-maintenance-designs-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;');
    await work(db, file);
  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
}
const design = (db, id, client, site, logo = null) => db.prepare('INSERT INTO maintenance_designs(id,client_id,site_id,design,logo_sha256,updated_at) VALUES(?,?,?,?,?,?)').run(id, client, site, '{}', logo, at);

test('migration 41 only adds the two tables, keeps the saved design, runs twice, and the release before opens the database', () => withDatabase((db, file) => {
  assert.deepEqual(ours, { version: 41, name: 'maintenance-designs', compatible: true, up: ours.up }); assert.equal(compatFloor(migrations), 1);
  migrate(db, { file, list: older, log: quiet });
  const saved = JSON.stringify({ title: 'Our own words', message: 'Soon', color: '#123456', layout: 'editorial', theme: 'light', typeScale: 'bold' });
  db.prepare("INSERT INTO settings VALUES('maintenance',?)").run(saved);
  const before = schema(db), result = migrate(db, { file, list: only, log: quiet });
  assert.deepEqual([result.from, result.to], [older.at(-1).version, ours.version]);
  ours.up(db);
  assert.deepEqual(schema(db).map(row => row.name).filter(name => !before.some(row => row.name === name)), ['maintenance_designs', 'maintenance_designs_logo', 'maintenance_logos']);
  for (const row of before) assert.deepEqual(schema(db).find(item => item.name === row.name), row, `${row.name} keeps its definition`);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='maintenance'").get().value, saved);
  assert.doesNotThrow(() => migrate(db, { file, list: older, log: quiet }));
}));

test('a design belongs to one client or one app, goes with it, and a used logo cannot be removed', () => withDatabase((db, file) => {
  migrate(db, { file, log: quiet });
  db.exec(`INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('s','Server','server.example.invalid',22,'root','k','f','${at}');
    INSERT INTO sites VALUES('site','s','app','{}','${at}');INSERT INTO clients(id,name,created_at,updated_at) VALUES('client','Client','${at}','${at}');`);
  const logo = db.prepare('INSERT INTO maintenance_logos VALUES(?,?,16,16,?,?)');
  logo.run(sha, 'image/png', Buffer.alloc(102400), at);
  assert.throws(() => logo.run('b'.repeat(64), 'image/svg+xml', Buffer.alloc(1), at), /CHECK/); assert.throws(() => logo.run('b'.repeat(64), 'image/png', Buffer.alloc(102401), at), /CHECK/); assert.throws(() => logo.run('short', 'image/png', Buffer.alloc(1), at), /CHECK/);
  assert.throws(() => design(db, 'x', null, null), /CHECK/); assert.throws(() => design(db, 'x', 'client', 'site'), /CHECK/); assert.throws(() => design(db, 'x', 'gone', null), /FOREIGN KEY/); assert.throws(() => design(db, 'x', 'client', null, 'c'.repeat(64)), /FOREIGN KEY/);
  design(db, 'one', 'client', null, sha); design(db, 'two', null, 'site');
  assert.throws(() => design(db, 'three', 'client', null), /UNIQUE/); assert.throws(() => design(db, 'four', null, 'site'), /UNIQUE/);
  assert.throws(() => db.prepare('DELETE FROM maintenance_logos').run(), /FOREIGN KEY/);
  db.exec("DELETE FROM clients WHERE id='client';DELETE FROM sites WHERE id='site'");
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM maintenance_designs').get().n, 0);
  assert.equal(db.prepare('DELETE FROM maintenance_logos').run().changes, 1);
}));
