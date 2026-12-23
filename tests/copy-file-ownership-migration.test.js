import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor, schemaVersion, COPY_DAMAGED_ERROR } from '../src/migrations.js';

const quiet = () => {}, ours = migrations.find(migration => migration.name === 'copy-file-ownership');
const upTo = version => migrations.filter(migration => migration.version <= version);
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));
const at = '2026-12-01T00:00:00.000Z';
async function withDatabase(work) {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-copy-ownership-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;');
    await work(db, file);
  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
}
const missingError = 'The storage check could not find this copy on the destination. Retry copies it again.';
function seed(db) {
  db.exec(`INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('s','Server','server.example.invalid',22,'root','k','f','${at}');
    INSERT INTO sites VALUES('site','s','app','{}','${at}');
    INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES('j','site','backup','completed','completed','${at}');
    INSERT INTO backups VALUES('b','site','j','${at}','/fixture/b.enc',10,'${'a'.repeat(64)}','{}',0,1,'${at}');`);
  const copy = db.prepare('INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,last_error,delete_state,next_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  copy.run('b', 'verified', 'folder:verified:/docknest/b.enc', 'verified', at, null, null, null, at, at);
  copy.run('b', 'damaged', 'folder:damaged:/docknest/b.enc', 'gave_up', at, COPY_DAMAGED_ERROR, null, null, at, at);
  copy.run('b', 'retried', 'folder:retried:/docknest/b.enc', 'pending', at, COPY_DAMAGED_ERROR, null, null, at, at);
  copy.run('b', 'missing', 'folder:missing:/docknest/b.enc', 'gave_up', at, missingError, null, null, at, at);
  copy.run('b', 'conflict', 'folder:conflict:/docknest/b.enc', 'failed', null, COPY_DAMAGED_ERROR, null, null, at, at);
  copy.run('b', 'waiting', 'folder:waiting:/docknest/b.enc', 'failed', null, null, 'pending', Date.parse(at) + 3600000, at, at);
}
const owned = db => Object.fromEntries(db.prepare('SELECT target_id,file_owned,delete_problem,delete_retry_at FROM backup_copies ORDER BY target_id').all().map(row => [row.target_id, [row.file_owned, row.delete_problem, row.delete_retry_at]]));

test('migration 36 is one compatible line, the damaged copy error has one source and the floor stays 1', async () => {
  const lines = (await readFile(new URL('../src/migrations.js', import.meta.url), 'utf8')).split(/\r?\n/).filter(line => line.includes("name: 'copy-file-ownership'"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^ {2}\{ version: 36, name: 'copy-file-ownership', compatible: true, up: copyFileOwnership \},$/);
  assert.equal(ours.version, 36); assert.equal(compatFloor(migrations), 1);
  const { COPY_ERRORS } = await import('../src/artifact-journal.js');
  assert.equal(COPY_ERRORS.damaged, COPY_DAMAGED_ERROR);
});

test('a v35 database marks only copy files DockNest wrote as its own, adds the indexes, keeps every row, and running it again changes nothing', () => withDatabase((db, file) => {
  migrate(db, { file, list: upTo(35), log: quiet });
  seed(db);
  const before = schema(db), rows = db.prepare('SELECT backup_id,target_id,path,status,last_error,delete_state,next_attempt_at FROM backup_copies ORDER BY target_id').all().map(row => ({ ...row }));
  const result = migrate(db, { file, log: quiet });
  assert.deepEqual([result.from, result.to], [35, schemaVersion]);
  assert.deepEqual(owned(db), { conflict: [0, null, null], damaged: [1, null, null], missing: [0, null, null], retried: [1, null, null], verified: [1, null, null], waiting: [0, null, null] });
  assert.deepEqual(db.prepare('SELECT backup_id,target_id,path,status,last_error,delete_state,next_attempt_at FROM backup_copies ORDER BY target_id').all().map(row => ({ ...row })), rows);
  const added = schema(db).map(row => row.name).filter(name => !before.some(row => row.name === name)).sort();
  assert.deepEqual(added, ['backup_verification_history_backup', 'backup_verification_real_checks', 'backups_path', 'boot_recovery_servers', 'maintenance_custom', 'maintenance_custom_picture', 'maintenance_designs', 'maintenance_designs_logo', 'maintenance_logos', 'maintenance_state', 'restore_tests_site_result']);
  for (const row of before.filter(row => row.name !== 'backup_copies')) assert.deepEqual(schema(db).find(item => item.name === row.name), row, `${row.name} keeps its definition`);
  db.prepare("UPDATE backup_copies SET file_owned=0 WHERE target_id='verified'").run();
  ours.up(db);
  assert.equal(db.prepare("SELECT file_owned FROM backup_copies WHERE target_id='verified'").get().file_owned, 0, 'a second run does not backfill again');
  assert.throws(() => db.prepare("UPDATE backup_copies SET file_owned=2 WHERE target_id='verified'").run(), /CHECK/);
  assert.throws(() => db.prepare("UPDATE backup_copies SET delete_problem='other' WHERE target_id='verified'").run(), /CHECK/);
  assert.throws(() => db.prepare("UPDATE backup_copies SET delete_retry_at='soon' WHERE target_id='verified'").run(), /CHECK/);
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT id FROM restore_tests WHERE site_id='site' AND result='passed' ORDER BY finished_at DESC,id DESC LIMIT 1").all().map(row => row.detail).join(' ');
  assert.match(plan, /restore_tests_site_result/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
  assert.match(db.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM backups WHERE path='x'").all().map(row => row.detail).join(' '), /backups_path/);
}));

test('a release on schema 35 keeps running on a newer database', () => withDatabase((db, file) => {
  migrate(db, { file, log: quiet });
  const before = schema(db), messages = [];
  assert.deepEqual(migrate(db, { file, list: upTo(35), log: message => messages.push(message) }), { from: schemaVersion, to: schemaVersion, snapshot: null });
  assert.match(messages.join('\n'), /only adds compatible objects/);
  assert.deepEqual(schema(db), before);
  seed(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM backup_copies WHERE file_owned=0").get().n, 6, 'rows an older release adds are not marked as DockNest-written');
}));

test('migration 37 remembers which damaged copy files DockNest wrote and which destination a delete waits for, once, and a release on schema 36 keeps running on it', () => withDatabase((db, file) => {
  const damaged = migrations.find(migration => migration.name === 'copy-damaged-file');
  assert.equal(damaged.version, 37); assert.equal(damaged.compatible, true);
  migrate(db, { file, list: upTo(35), log: quiet });
  seed(db);
  migrate(db, { file, list: upTo(36), log: quiet });
  const rows = db.prepare('SELECT backup_id,target_id,path,status,last_error,file_owned FROM backup_copies ORDER BY target_id').all().map(row => ({ ...row }));
  assert.deepEqual(migrate(db, { file, list: upTo(37), log: quiet }).to, 37);
  const marks = () => Object.fromEntries(db.prepare('SELECT target_id,damaged_file FROM backup_copies ORDER BY target_id').all().map(row => [row.target_id, row.damaged_file]));
  assert.deepEqual(marks(), { conflict: 0, damaged: 1, missing: 0, retried: 1, verified: 0, waiting: 0 });
  assert.deepEqual(db.prepare('SELECT backup_id,target_id,path,status,last_error,file_owned FROM backup_copies ORDER BY target_id').all().map(row => ({ ...row })), rows);
  db.prepare("UPDATE backup_copies SET damaged_file=0 WHERE target_id='damaged'").run();
  damaged.up(db);
  assert.equal(marks().damaged, 0, 'a second run does not backfill again');
  assert.throws(() => db.prepare("UPDATE backup_copies SET damaged_file=2 WHERE target_id='damaged'").run(), /CHECK/);
  assert.throws(() => db.prepare("UPDATE backup_copies SET delete_waiting_for=? WHERE target_id='damaged'").run('x'.repeat(65)), /CHECK/);
  const messages = [];
  assert.deepEqual(migrate(db, { file, list: upTo(36), log: message => messages.push(message) }), { from: 37, to: 37, snapshot: null });
  assert.match(messages.join('\n'), /only adds compatible objects/);
}));
