import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor } from '../src/migrations.js';

const quiet = () => {}, ours = migrations.find(migration => migration.name === 'storage-check-limit');
const upTo = version => migrations.filter(migration => migration.version <= version);
const previous = migrations[migrations.indexOf(ours) - 1];
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));
async function withDatabase(work) {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-storage-check-migration-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;');
    await work(db, file);
  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
}

test('migration 29 is one compatible line and the compatibility floor stays 1', async () => {
  const lines = (await readFile(new URL('../src/migrations.js', import.meta.url), 'utf8')).split(/\r?\n/).filter(line => line.includes("name: 'storage-check-limit'"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^ {2}\{ version: 29, name: 'storage-check-limit', compatible: true, up: db => db\.exec\(storageCheckLimitSchema\) \},$/);
  assert.equal(ours.version, 29); assert.equal(previous.version, 28); assert.equal(compatFloor(migrations), 1);
});

test('a v28 database gains only the new tables and indexes, keeps every row, and the check stays off', () => withDatabase((db, file) => {
  migrate(db, { file, list: upTo(previous.version), log: quiet });
  const at = '2026-12-01T00:00:00.000Z';
  db.prepare("INSERT INTO storage_targets VALUES('t1','Offsite','sftp.example.invalid',22,'docknest','0000','password','sealed','/backups',1000,'connected',?,?)").run(at, at);
  db.prepare("INSERT INTO settings VALUES('backup_storage_target','t1')").run();
  const before = schema(db), rows = table => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all().map(row => ({ ...row }));
  const kept = { settings: rows('settings').filter(row => row.key !== 'schema_compat_floor'), storage_targets: rows('storage_targets') };
  const result = migrate(db, { file, list: upTo(ours.version), log: quiet });
  assert.deepEqual([result.from, result.to], [28, 29]);
  for (const row of before) assert.deepEqual(schema(db).find(item => item.name === row.name), row, `${row.name} keeps its definition`);
  assert.deepEqual(schema(db).map(row => row.name).filter(name => !before.some(row => row.name === name)).sort(), ['storage_check_items', 'storage_check_items_backup', 'storage_check_items_state', 'storage_check_running', 'storage_check_runs', 'storage_check_runs_started', 'storage_check_settings', 'storage_limit_operations', 'storage_target_limits']);
  assert.deepEqual({ settings: rows('settings').filter(row => row.key !== 'schema_compat_floor'), storage_targets: rows('storage_targets') }, kept);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_check_settings').get().n, 0, 'no row means the check is off');
  assert.deepEqual(migrate(db, { file, list: upTo(ours.version), log: quiet }), { from: 29, to: 29, snapshot: null });
}));

test('3.0.10 (schema 28) keeps opening a v29 or newer database without changes', () => withDatabase((db, file) => {
  migrate(db, { file, log: quiet });
  const messages = [], latest = migrations.at(-1).version;
  assert.deepEqual(migrate(db, { file, list: upTo(28), log: message => messages.push(message) }), { from: latest, to: latest, snapshot: null });
  assert.match(messages.join('\n'), /only adds compatible objects/);
}));

test('the tables refuse bad values: one running run, one settings row, limits of at least 1 GiB, cascade on target removal', () => withDatabase((db, file) => {
  migrate(db, { file, list: upTo(ours.version), log: quiet });
  const at = '2026-12-01T00:00:00.000Z';
  const run = db.prepare('INSERT INTO storage_check_runs(id,trigger,state,started_at) VALUES(?,?,?,?)');
  run.run('r1', 'manual', 'running', at);
  assert.throws(() => run.run('r2', 'schedule', 'running', at), /UNIQUE/);
  run.run('r3', 'schedule', 'completed', at);
  assert.throws(() => run.run('r4', 'cron', 'completed', at), /CHECK/);
  assert.throws(() => run.run('r5', 'manual', 'paused', at), /CHECK/);
  const item = db.prepare('INSERT INTO storage_check_items(run_id,backup_id,target_id,role,path,size,state) VALUES(?,?,?,?,?,?,?)');
  item.run('r1', 'b1', 'env', 'main', '/fixture/b1.enc', 10, 'pending');
  assert.throws(() => item.run('r1', 'b1', 'env', 'main', '/fixture/b1.enc', 10, 'pending'), /UNIQUE|PRIMARY/);
  assert.throws(() => item.run('r1', 'b2', 'env', 'mirror', '/fixture/b2.enc', 10, 'pending'), /CHECK/);
  assert.throws(() => item.run('r1', 'b3', 'env', 'main', '/fixture/b3.enc', 10, 'broken'), /CHECK/);
  db.prepare('DELETE FROM storage_check_runs WHERE id=?').run('r1');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_check_items').get().n, 0, 'items go with their run');
  const settings = db.prepare('INSERT INTO storage_check_settings(id,enabled,cadence,next_due_at,updated_at) VALUES(?,?,?,?,?)');
  settings.run(1, 0, 'weekly', null, at);
  assert.throws(() => settings.run(2, 0, 'weekly', null, at), /CHECK/);
  assert.throws(() => db.prepare("UPDATE storage_check_settings SET cadence='daily'").run(), /CHECK/);
  db.prepare("INSERT INTO storage_targets VALUES('t1','Offsite','sftp.example.invalid',22,'docknest','0000','password','sealed','/backups',1000,'connected',?,?)").run(at, at);
  const limit = db.prepare('INSERT INTO storage_target_limits(target_id,limit_bytes,updated_at) VALUES(?,?,?)');
  assert.throws(() => limit.run('t1', 1024 ** 3 - 1, at), /CHECK/);
  assert.throws(() => limit.run('missing', 1024 ** 3, at), /FOREIGN KEY/);
  limit.run('t1', 1024 ** 3, at);
  assert.throws(() => db.prepare("UPDATE storage_target_limits SET state='over'").run(), /CHECK/);
  assert.throws(() => db.prepare("UPDATE storage_target_limits SET reason='full'").run(), /CHECK/);
  db.prepare("DELETE FROM storage_targets WHERE id='t1'").run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_target_limits').get().n, 0);
}));
