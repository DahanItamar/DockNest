import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor } from '../src/migrations.js';

const quiet = () => {}, at = '2026-12-23T00:00:00.000Z', sha = 'a'.repeat(64);
const ours = migrations.find(migration => migration.name === 'maintenance-custom'), upTo = version => migrations.filter(migration => migration.version <= version);
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));
async function withDatabase(work) {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-maintenance-custom-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;');
    await work(db, file);
  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
}

for (const from of [39, 41]) test(`migration 42 only adds its table to a version ${from} database, runs twice, and the release before opens it`, () => withDatabase((db, file) => {
  assert.deepEqual(ours, { version: 42, name: 'maintenance-custom', compatible: true, up: ours.up }); assert.equal(compatFloor(migrations), 1);
  migrate(db, { file, list: upTo(from), log: quiet });
  const saved = JSON.stringify({ title: 'Our own words', message: 'Soon', color: '#123456', layout: 'editorial', theme: 'light', typeScale: 'bold' });
  db.prepare("INSERT INTO settings VALUES('maintenance',?)").run(saved);
  migrate(db, { file, list: upTo(41), log: quiet });
  const before = schema(db), result = migrate(db, { file, list: upTo(42), log: quiet });
  assert.deepEqual([result.from, result.to], [41, 42]); ours.up(db);
  assert.deepEqual(schema(db).map(row => row.name).filter(name => !before.some(row => row.name === name)), ['maintenance_custom', 'maintenance_custom_picture']);
  for (const row of before) assert.deepEqual(schema(db).find(item => item.name === row.name), row, `${row.name} keeps its definition`);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='maintenance'").get().value, saved);
  assert.doesNotThrow(() => migrate(db, { file, list: upTo(from), log: quiet }));
}));

test('the table keeps one design per name, two kinds, 240 KB, and holds on to its picture', () => withDatabase((db, file) => {
  migrate(db, { file, log: quiet });
  db.prepare("INSERT INTO maintenance_logos VALUES(?,'image/png',16,16,?,?)").run(sha, Buffer.alloc(10), at);
  const add = (id, name, kind = 'blocks', look = '{}', picture = null) => db.prepare('INSERT INTO maintenance_custom(id,name,kind,base,look,picture_sha256,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id, name, kind, 'split', look, picture, at, at);
  add('one', 'Summer', 'blocks', 'x'.repeat(245_760), sha); add('two', 'Winter', 'html');
  assert.equal(db.prepare("SELECT revision FROM maintenance_custom WHERE id='one'").get().revision, 1);
  assert.throws(() => add('three', 'SUMMER'), /UNIQUE/); assert.throws(() => add('three', 'Three', 'script'), /CHECK/); assert.throws(() => add('three', 'Three', 'blocks', 'x'.repeat(245_761)), /CHECK/); assert.throws(() => add('three', 'Three', 'blocks', 'é'.repeat(122_881)), /CHECK/);
  assert.throws(() => add('three', 'Three', 'blocks', '{}', 'b'.repeat(64)), /FOREIGN KEY/); assert.throws(() => db.prepare('DELETE FROM maintenance_logos').run(), /FOREIGN KEY/);
}));
